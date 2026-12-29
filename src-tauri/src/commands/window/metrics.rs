//! The Usage heatmap's counters, read for Settings.

use crate::domain::ui::metrics::{DailyMetric, Metric};
use crate::infra::stores::daily_metrics;
use crate::domain::ui::ui_error::UiError;

use crate::commands::blocking;

#[tauri::command]
pub async fn daily_metrics(metrics: Vec<Metric>) -> Result<Vec<DailyMetric>, UiError> {
    blocking(move || daily_metrics::read(&metrics)).await
}
