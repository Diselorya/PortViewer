use super::*;
use crate::attribution::system::ProcessRecord;
use crate::network::types::AttributionConfidence;
use serde_json::json;

fn entry(created_at: Option<&str>) -> PortEntry {
    serde_json::from_value(json!({"protocol":"Tcp","ip_version":"V4","local_address":"127.0.0.1","local_port":8080,"remote_address":null,"remote_port":null,"state":"Listen","pid":42,"process_name":"node","process_path":"/srv/node","process_created_at":created_at,"process_status":"Available","process_status_message":null,"attributions":[]})).unwrap()
}

fn data(created_at: Option<&str>) -> AttributionData {
    let system = SystemSnapshot {
        processes: HashMap::from([(
            42,
            ProcessRecord {
                process_id: 42,
                parent_process_id: 1,
                name: Some("node".to_string()),
                executable_path: None,
                command_line: None,
                created_at: created_at.map(str::to_string),
            },
        )]),
        ..Default::default()
    };
    AttributionData {
        system: Some(system),
        docker: None,
        iis: None,
        nginx: None,
        reports: vec![AttributionResolverReport {
            resolver: "Node.js / Python".to_string(),
            status: AttributionScanStatus::Complete,
            matched_count: 0,
            message: None,
            elevation_may_help: false,
        }],
    }
}

fn runtime() -> Vec<ServiceAttribution> {
    vec![ServiceAttribution {
        kind: AttributionKind::NodeApplication,
        name: "fixture-project".to_string(),
        description: None,
        confidence: AttributionConfidence::High,
        source: "fixture".to_string(),
        facts: vec![],
    }]
}

#[test]
fn should_classify_a_shared_pid_once_but_count_every_endpoint() {
    let mut entries = vec![entry(Some("created")); 1000];
    let mut calls = 0;
    let reports = enrich_with_data(&mut entries, &data(Some("created")), |_, _| {
        calls += 1;
        runtime()
    });
    assert_eq!(calls, 1);
    assert_eq!(reports[0].matched_count, 1000);
    assert!(entries.iter().all(|entry| entry.attributions == runtime()));
}

#[test]
fn should_check_each_endpoint_creation_time_before_reusing_a_pid_cache_entry() {
    let mut entries = vec![entry(Some("current")), entry(Some("previous")), entry(None)];
    let mut calls = 0;
    enrich_with_data(&mut entries, &data(Some("current")), |_, _| {
        calls += 1;
        runtime()
    });
    assert_eq!(calls, 1);
    assert_eq!(entries[0].attributions, runtime());
    assert!(entries[1].attributions.is_empty());
    assert!(entries[2].attributions.is_empty());
}

#[test]
fn should_not_classify_processes_without_a_confirmed_creation_time() {
    let mut entries = vec![entry(Some("created")), entry(None)];
    let mut calls = 0;
    enrich_with_data(&mut entries, &data(None), |_, _| {
        calls += 1;
        runtime()
    });
    assert_eq!(calls, 0);
    assert!(entries.iter().all(|entry| entry.attributions.is_empty()));
}

#[test]
fn should_scope_process_attribution_cache_to_one_enrichment_snapshot() {
    let mut entries = vec![entry(Some("created")); 2];
    let data = data(Some("created"));
    let mut calls = 0;
    enrich_with_data(&mut entries, &data, |_, _| {
        calls += 1;
        runtime()
    });
    enrich_with_data(&mut entries, &data, |_, _| {
        calls += 1;
        runtime()
    });
    assert_eq!(calls, 2);
}

#[test]
fn should_preserve_empty_enrichment_without_invoking_process_lookups() {
    let mut calls = 0;
    let reports = enrich_with_data(&mut [], &data(Some("created")), |_, _| {
        calls += 1;
        runtime()
    });
    assert_eq!(calls, 0);
    assert_eq!(reports[0].matched_count, 0);
}
