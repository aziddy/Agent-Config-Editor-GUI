//! Codex overwrites its one consolidation job on each claim. Keep only the
//! attempts we actually observed, across navigation and optionally across restarts.

use super::memory_runs;
use crate::error::{AppError, AppResult};
use crate::fsutil::{self, Homes};
use crate::model::{
    ConsolidationHistory, ConsolidationRun, ConsolidationStatus as Status, MemoryJob, MemoryStore,
};
use std::collections::{BTreeMap, HashMap};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::Duration;

type Attempts = BTreeMap<i64, ConsolidationRun>;

impl ConsolidationRun {
    fn observed(job: &MemoryJob, selected: usize) -> Option<Self> {
        let started_at = job.started_at?;
        if job.finished_at.is_some_and(|end| end < started_at) {
            return None;
        }
        // Enqueuing more work changes status to pending while preserving the
        // previous finish and error. Never count the queue itself as a run.
        let status = match job.status.as_str() {
            "pending" | "done" if job.finished_at.is_some() && !job.has_error => Status::Done,
            "pending" if job.finished_at.is_some() => Status::Error,
            "error" => Status::Error,
            "running" => Status::Running,
            "expired" => Status::Expired,
            _ => return None,
        };
        Some(Self {
            started_at,
            finished_at: match status {
                Status::Done | Status::Error => job.finished_at,
                _ => None,
            },
            status,
            selected_count: (status == Status::Done).then_some(selected),
        })
    }
}

#[derive(Clone)]
pub struct Consolidations {
    directory: PathBuf,
    observed: Arc<Mutex<HashMap<PathBuf, Attempts>>>,
}

impl Consolidations {
    pub fn new(homes: &Homes, data: &Path) -> Self {
        let root = if homes.sandbox {
            homes.home.join(".ace")
        } else {
            data.to_owned()
        };
        Self {
            directory: root.join("consolidations"),
            observed: Arc::default(),
        }
    }

    pub fn monitor(&self, homes: Homes) {
        let history = self.clone();
        tauri::async_runtime::spawn(async move {
            loop {
                let observer = history.clone();
                let homes = homes.clone();
                let _ = tauri::async_runtime::spawn_blocking(move || {
                    memory_runs::observe_stores(&homes, &observer);
                })
                .await;
                tokio::time::sleep(Duration::from_secs(120)).await;
            }
        });
    }

    pub(super) fn observe(&self, database: &Path, job: &MemoryJob, selected: usize) {
        let Some(attempt) = ConsolidationRun::observed(job, selected) else {
            return;
        };
        let Ok(mut observed) = self.observed.lock() else {
            return;
        };
        let runs = observed.entry(database.to_owned()).or_default();
        // Never regress a finished attempt on a late poll, or rewrite its
        // original selection count when Codex prunes individual notes later.
        if runs
            .get(&attempt.started_at)
            .is_none_or(|r| r.finished_at.is_none())
        {
            runs.insert(attempt.started_at, attempt);
        }
    }

    fn file(&self, database: &Path) -> AppResult<PathBuf> {
        let id = fsutil::sha256_hex(database.as_os_str().as_encoded_bytes());
        let path = self.directory.join(format!("{id}.json"));
        if path.is_symlink()
            || self.directory.is_symlink()
            || self.directory.parent().is_some_and(Path::is_symlink)
        {
            return Err(AppError::invalid(
                "Cannot use a symbolic link for consolidation history",
            ));
        }
        Ok(path)
    }

    fn session(&self, database: &Path) -> Attempts {
        self.observed
            .lock()
            .ok()
            .and_then(|m| m.get(database).cloned())
            .unwrap_or_default()
    }

    /// Read the archive each time so applying a preview or another app instance's
    /// save is reflected on refresh. A damaged archive must not hide live jobs.
    fn snapshot(&self, database: &Path) -> AppResult<(ConsolidationHistory, Option<String>)> {
        let path = self.file(database)?;
        let text = fsutil::read_text_opt(&path)?;
        let saved: Vec<ConsolidationRun> = match &text {
            Some(text) => serde_json::from_str(text)
                .map_err(|_| AppError::parse("Cannot read saved consolidation history", &path))?,
            None => Vec::new(),
        };
        let mut runs = Attempts::new();
        for row in saved {
            if row.finished_at.is_none_or(|end| end < row.started_at)
                || !matches!(row.status, Status::Done | Status::Error)
                || runs.insert(row.started_at, row).is_some()
            {
                return Err(AppError::parse("Invalid saved consolidation result", &path));
            }
        }
        // Prefer a saved observation, including its original chat count, even
        // when we first see the same job after a restart and some notes are gone.
        let mut unsaved = false;
        for (start, attempt) in self.session(database) {
            if let std::collections::btree_map::Entry::Vacant(entry) = runs.entry(start) {
                unsaved |= attempt.finished_at.is_some();
                entry.insert(attempt);
            }
        }
        let runs = rows(runs);
        let hash = text.map(|s| fsutil::sha256_hex(s.as_bytes()));
        Ok((
            ConsolidationHistory {
                runs,
                unsaved,
                warning: None,
            },
            hash,
        ))
    }

    pub(super) fn view(&self, database: &Path) -> ConsolidationHistory {
        match self.snapshot(database) {
            Ok((history, _)) => history,
            Err(error) => ConsolidationHistory {
                runs: rows(self.session(database)),
                warning: Some(error.message),
                unsaved: false,
            },
        }
    }

    pub fn archive(
        &self,
        homes: &Homes,
        store: MemoryStore,
    ) -> AppResult<(PathBuf, String, Option<String>)> {
        let database = memory_runs::store_database(homes, store)?
            .ok_or_else(|| AppError::invalid("The selected memory store is no longer available"))?;
        let (history, hash) = self.snapshot(&database)?;
        let finished: Vec<_> = history
            .runs
            .into_iter()
            .filter(|r| r.finished_at.is_some())
            .collect();
        if finished.is_empty() {
            return Err(AppError::invalid(
                "No finished consolidation attempts to save",
            ));
        }
        let text = format!("{}\n", serde_json::to_string_pretty(&finished)?);
        Ok((self.file(&database)?, text, hash))
    }
}

fn rows(runs: Attempts) -> Vec<ConsolidationRun> {
    let mut rows: Vec<_> = runs.into_values().rev().collect();
    for older in rows.iter_mut().skip(1) {
        if older.status == Status::Running {
            older.status = Status::Unknown;
        }
    }
    rows
}
