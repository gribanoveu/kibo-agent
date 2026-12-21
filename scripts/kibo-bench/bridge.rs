// Minimal subset of the provider API required to compile the real metrics module.
mod domain {
    pub mod llm {
        pub struct ChatUsage {
            pub prompt_tokens: u32,
            pub completion_tokens: u32,
            pub total_tokens: u32,
            pub cached_tokens: u32,
            pub reasoning_tokens: u32,
        }
    }
}
#[path = "src-tauri/src/domain/metrics.rs"]
mod metrics;

fn main() {
    let mut rows = Vec::new();
    for (model, cached) in [("alpha", 70), ("beta", 35), ("alpha", 11)] {
        let usage = domain::llm::ChatUsage {
            prompt_tokens: 100, completion_tokens: 18, total_tokens: 118,
            cached_tokens: cached, reasoning_tokens: 8,
        };
        for (metric, key, value) in metrics::of_usage(model, "12", &usage) {
            rows.push(metrics::DailyMetric {
                day: "2026-10-09".into(), metric, key: key.into(), value,
            });
        }
    }
    println!("{}", serde_json::to_string(&rows).unwrap());
}
