use super::*;
use serde_json::json;

fn snapshot() -> DockerSnapshot {
    DockerSnapshot::from_inspect(serde_json::from_value(json!([
        {"Id":"abcdef123456","Name":"/api-a","Config":{"Image":"demo/api","Labels":{}},"NetworkSettings":{"Ports":{"80/tcp":[{"HostIp":"0.0.0.0","HostPort":"8080"}],"53/udp":[{"HostIp":"0.0.0.0","HostPort":"5353"}]}}},
        {"Id":"fedcba654321","Name":"/api-b","Config":{"Image":"demo/api","Labels":{}},"NetworkSettings":{"Ports":{"80/tcp":[{"HostIp":"0.0.0.0","HostPort":"8080"}]}}}
    ])).unwrap())
}

fn entry() -> PortEntry {
    serde_json::from_value(json!({"protocol":"Tcp","ip_version":"V4","local_address":"0.0.0.0","local_port":8080,"remote_address":null,"remote_port":null,"state":"Listen","pid":42,"process_name":"com.docker.backend.exe","process_path":null,"process_created_at":null,"process_status":"Available","process_status_message":null,"attributions":[]})).unwrap()
}

#[test]
fn should_preserve_all_containers_published_on_a_confirmed_docker_listener() {
    let result = snapshot().matches(&entry());
    assert_eq!(result.len(), 2);
    assert!(result
        .iter()
        .all(|item| item.confidence == AttributionConfidence::Exact));
}

#[test]
fn should_reject_a_known_non_docker_process_listening_on_the_same_port() {
    let mut entry = entry();
    entry.process_name = Some("node.exe".to_string());
    assert!(snapshot().matches(&entry).is_empty());
}

#[test]
fn should_reject_non_listening_tcp_connections_with_a_reused_published_port() {
    for state in [
        ConnectionState::Established,
        ConnectionState::TimeWait,
        ConnectionState::SynSent,
    ] {
        let mut entry = entry();
        entry.state = Some(state);
        entry.remote_address = Some("192.0.2.8".to_string());
        entry.remote_port = Some(443);
        assert!(snapshot().matches(&entry).is_empty());
    }
}

#[test]
fn should_preserve_udp_bindings_without_a_tcp_listening_state() {
    let mut entry = entry();
    entry.protocol = Protocol::Udp;
    entry.state = None;
    entry.local_port = 5353;
    assert_eq!(snapshot().matches(&entry).len(), 1);
}

#[test]
fn should_keep_unknown_or_system_owned_mappings_as_explicit_candidates() {
    for pid in [4, 42] {
        let mut entry = entry();
        entry.pid = pid;
        entry.process_name = None;
        entry.process_path = None;
        let result = snapshot().matches(&entry);
        assert_eq!(result.len(), 2);
        assert!(result
            .iter()
            .all(|item| item.confidence == AttributionConfidence::Medium));
        assert!(result[0].facts.iter().any(|fact| fact.label == "归属依据"));
    }
}

#[test]
fn should_use_a_case_insensitive_executable_basename_before_a_changed_process_title() {
    let mut entry = entry();
    entry.process_name = Some("changed-title".to_string());
    entry.process_path =
        Some("C:\\Program Files\\Docker\\Docker\\Com.Docker.Backend.EXE".to_string());
    assert_eq!(snapshot().matches(&entry).len(), 2);
}

#[test]
fn should_reject_a_docker_title_when_the_known_executable_is_another_program() {
    let mut entry = entry();
    entry.process_path = Some("C:\\Program Files\\nodejs\\node.exe".to_string());
    assert!(snapshot().matches(&entry).is_empty());
}

#[test]
fn should_not_cross_match_protocols_or_ip_families() {
    let mut entry = entry();
    entry.protocol = Protocol::Udp;
    entry.state = None;
    assert!(snapshot().matches(&entry).is_empty());
    entry.protocol = Protocol::Tcp;
    entry.state = Some(ConnectionState::Listen);
    entry.local_address = "::".to_string();
    entry.ip_version = crate::network::types::IpVersion::V6;
    assert!(snapshot().matches(&entry).is_empty());
}
