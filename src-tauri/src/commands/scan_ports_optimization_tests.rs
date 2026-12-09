use super::*;
use crate::network::types::ProcessStatus;
use serde_json::json;

fn entry(pid: u32) -> PortEntry {
    serde_json::from_value(json!({"protocol":"Tcp","ip_version":"V4","local_address":"127.0.0.1","local_port":8080,"remote_address":null,"remote_port":null,"state":"Listen","pid":pid,"process_name":"outdated","process_path":"/outdated","process_created_at":"outdated","process_status":"Available","process_status_message":null,"attributions":[]})).unwrap()
}

fn identity(status: ProcessStatus) -> ProcessInfo {
    ProcessInfo {
        name: Some("fresh-name".to_string()),
        path: Some("/fresh/path".to_string()),
        created_at: Some("fresh-created-at".to_string()),
        status,
        status_message: Some("identity message".to_string()),
    }
}

#[test]
fn should_resolve_each_distinct_pid_once_for_all_scoped_endpoints() {
    let mut entries = vec![entry(42); 1000];
    entries.extend([entry(0), entry(4), entry(43), entry(43)]);
    let mut calls = HashMap::new();
    resolve_processes(&mut entries, |pid| {
        *calls.entry(pid).or_insert(0) += 1;
        identity(ProcessStatus::Available)
    });
    assert_eq!(calls, HashMap::from([(0, 1), (4, 1), (42, 1), (43, 1)]));
    assert!(entries
        .iter()
        .all(|entry| entry.process_created_at.as_deref() == Some("fresh-created-at")));
}

#[test]
fn should_preserve_denied_exited_and_system_identity_statuses_on_every_endpoint() {
    for status in [
        ProcessStatus::AccessDenied,
        ProcessStatus::Exited,
        ProcessStatus::System,
        ProcessStatus::Partial,
        ProcessStatus::Unavailable,
    ] {
        let mut entries = vec![entry(42), entry(42)];
        resolve_processes(&mut entries, |_| identity(status));
        assert!(entries.iter().all(|entry| entry.process_status == status
            && entry.process_name.as_deref() == Some("fresh-name")
            && entry.process_status_message.as_deref() == Some("identity message")));
    }
}

#[test]
fn should_preserve_transport_and_endpoint_order_while_refreshing_identity() {
    let mut entries = vec![entry(42), entry(42)];
    entries[1].protocol = Protocol::Udp;
    entries[1].state = None;
    entries[1].local_port = 65535;
    resolve_processes(&mut entries, |_| identity(ProcessStatus::Available));
    assert_eq!(entries[0].protocol, Protocol::Tcp);
    assert_eq!(entries[1].protocol, Protocol::Udp);
    assert_eq!(entries[1].local_port, 65535);
    assert_eq!(entries[1].state, None);
}

#[test]
fn should_not_resolve_any_pid_for_an_empty_scan() {
    let mut calls = 0;
    resolve_processes(&mut [], |_| {
        calls += 1;
        identity(ProcessStatus::Available)
    });
    assert_eq!(calls, 0);
}
