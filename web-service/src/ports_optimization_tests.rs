use super::*;
use serde_json::json;

fn fixture(partial: bool, tcp_v6: &str, udp_scopes: bool) -> Snapshot {
    let mut scopes = vec![
        json!({"protocol":"Tcp","status":"Complete"}),
        json!({"protocol":"Tcp","status":tcp_v6}),
    ];
    if udp_scopes {
        scopes.extend([
            json!({"protocol":"Udp","status":"Complete"}),
            json!({"protocol":"Udp","status":"Complete"}),
        ]);
    }
    parse_snapshot(json!({
        "entries":[
            {"protocol":"Tcp","local_port":80,"state":"Established","pid":11},
            {"protocol":"Udp","local_port":80,"pid":12},
            {"protocol":"Tcp","local_port":80,"state":"Listen","pid":13},
            {"protocol":"Tcp","local_port":65535,"state":"Listen","pid":14},
            {"protocol":"Tcp","local_port":"80","state":"Listen","pid":15},
            {"protocol":"tcp","local_port":80,"state":"Listen","pid":16},
            {"protocol":"Tcp","local_port":-1,"pid":17},
            {"protocol":"Tcp","local_port":65536,"pid":18},
            {"local_port":80,"pid":19},
            {"protocol":"Udp","pid":20},
            null
        ],
        "timestamp":"2026-10-18T00:00:00Z",
        "is_partial":partial,
        "scopes":scopes,
        "warnings":[{"code":"fixture-warning"}]
    }))
    .unwrap()
}

#[test]
fn should_preserve_requested_order_duplicates_and_detailed_endpoint_order() {
    let snapshot = fixture(false, "Complete", true);
    let response = check_ports(&snapshot, vec![80, 65535, 80], ProtocolSelector::Both, true);
    let value = serde_json::to_value(response).unwrap();
    assert_eq!(value["requestedPorts"], json!([80, 65535, 80]));
    assert_eq!(
        value["results"],
        json!([
            {"port":80,"protocol":"tcp","status":"occupied","occupied":true,"endpointCount":2,"isListening":true,"endpoints":[
                {"protocol":"Tcp","local_port":80,"state":"Established","pid":11},
                {"protocol":"Tcp","local_port":80,"state":"Listen","pid":13}
            ]},
            {"port":80,"protocol":"udp","status":"occupied","occupied":true,"endpointCount":1,"isListening":true,"endpoints":[
                {"protocol":"Udp","local_port":80,"pid":12}
            ]},
            {"port":65535,"protocol":"tcp","status":"occupied","occupied":true,"endpointCount":1,"isListening":true,"endpoints":[
                {"protocol":"Tcp","local_port":65535,"state":"Listen","pid":14}
            ]},
            {"port":65535,"protocol":"udp","status":"available","occupied":false,"endpointCount":0,"isListening":true,"endpoints":[]},
            {"port":80,"protocol":"tcp","status":"occupied","occupied":true,"endpointCount":2,"isListening":true,"endpoints":[
                {"protocol":"Tcp","local_port":80,"state":"Established","pid":11},
                {"protocol":"Tcp","local_port":80,"state":"Listen","pid":13}
            ]},
            {"port":80,"protocol":"udp","status":"occupied","occupied":true,"endpointCount":1,"isListening":true,"endpoints":[
                {"protocol":"Udp","local_port":80,"pid":12}
            ]}
        ])
    );
}

#[test]
fn should_omit_all_detail_and_warning_fields_in_basic_responses() {
    let snapshot = fixture(false, "Complete", true);
    let value = serde_json::to_value(check_ports(
        &snapshot,
        vec![80],
        ProtocolSelector::Both,
        false,
    ))
    .unwrap();
    assert_eq!(
        value,
        json!({
            "apiVersion":1,
            "detailLevel":"basic",
            "checkedAt":"2026-10-18T00:00:00Z",
            "scanComplete":true,
            "requestedPorts":[80],
            "requestedProtocol":"both",
            "results":[
                {"port":80,"protocol":"tcp","status":"occupied","occupied":true},
                {"port":80,"protocol":"udp","status":"occupied","occupied":true}
            ]
        })
    );
}

#[test]
fn should_report_unknown_absence_but_keep_known_occupancy_with_incomplete_scopes() {
    let snapshot = fixture(true, "Failed", false);
    let value = serde_json::to_value(check_ports(
        &snapshot,
        vec![80, 443],
        ProtocolSelector::Both,
        true,
    ))
    .unwrap();
    assert_eq!(value["scanComplete"], false);
    assert_eq!(value["results"][0]["status"], "occupied");
    assert_eq!(value["results"][1]["status"], "occupied");
    assert_eq!(
        value["results"][2],
        json!({"port":443,"protocol":"tcp","status":"indeterminate","occupied":null,"endpointCount":0,"endpoints":[]})
    );
    assert_eq!(
        value["results"][3],
        json!({"port":443,"protocol":"udp","status":"indeterminate","occupied":null,"endpointCount":0,"endpoints":[]})
    );
}

#[test]
fn should_allow_protocol_specific_availability_while_global_scan_is_partial() {
    let snapshot = fixture(true, "Failed", true);
    let value = serde_json::to_value(check_ports(
        &snapshot,
        vec![443],
        ProtocolSelector::Udp,
        true,
    ))
    .unwrap();
    assert_eq!(value["scanComplete"], false);
    assert_eq!(
        value["results"],
        json!([{"port":443,"protocol":"udp","status":"available","occupied":false,"endpointCount":0,"isListening":true,"endpoints":[]}])
    );
}

#[test]
fn should_return_an_empty_result_for_an_empty_request_without_modifying_snapshot() {
    let snapshot = fixture(false, "Complete", true);
    let before = snapshot.entries.clone();
    let value =
        serde_json::to_value(check_ports(&snapshot, vec![], ProtocolSelector::Both, true)).unwrap();
    assert_eq!(value["results"], json!([]));
    assert_eq!(snapshot.entries, before);
}

#[test]
fn should_not_deduplicate_identical_scanned_endpoints() {
    let mut snapshot = fixture(false, "Complete", true);
    snapshot.entries.push(snapshot.entries[0].clone());
    let response = check_ports(&snapshot, vec![80], ProtocolSelector::Tcp, true);
    assert_eq!(response.results[0].endpoint_count, Some(3));
    assert_eq!(
        response.results[0].endpoints.as_ref().unwrap()[2],
        snapshot.entries[0]
    );
}

// Frozen v1.4 implementation retained only as the independent differential oracle.
fn legacy_check_ports(
    snapshot: &Snapshot,
    ports: Vec<u16>,
    selector: ProtocolSelector,
    detailed: bool,
) -> CheckResponse {
    let mut results = Vec::with_capacity(ports.len() * selector.protocols().len());
    for port in &ports {
        for protocol in selector.protocols() {
            let endpoints = snapshot
                .entries
                .iter()
                .filter(|entry| entry_matches(entry, *port, *protocol))
                .cloned()
                .collect::<Vec<_>>();
            let complete = protocol_is_complete(snapshot, *protocol);
            let status = if !endpoints.is_empty() {
                OccupancyStatus::Occupied
            } else if complete {
                OccupancyStatus::Available
            } else {
                OccupancyStatus::Indeterminate
            };
            let is_listening = (detailed && status != OccupancyStatus::Indeterminate).then(|| {
                *protocol == PortProtocol::Udp
                    || endpoints
                        .iter()
                        .any(|entry| entry.get("state").and_then(Value::as_str) == Some("Listen"))
            });
            results.push(PortStatus {
                port: *port,
                protocol: *protocol,
                status,
                occupied: match status {
                    OccupancyStatus::Occupied => Some(true),
                    OccupancyStatus::Available => Some(false),
                    OccupancyStatus::Indeterminate => None,
                },
                endpoint_count: detailed.then_some(endpoints.len()),
                is_listening,
                endpoints: detailed.then_some(endpoints),
            });
        }
    }

    CheckResponse {
        api_version: 1,
        detail_level: if detailed {
            DetailLevel::Detailed
        } else {
            DetailLevel::Basic
        },
        checked_at: snapshot.timestamp.clone(),
        scan_complete: !snapshot.is_partial
            && selector
                .protocols()
                .iter()
                .all(|protocol| protocol_is_complete(snapshot, *protocol)),
        requested_ports: ports,
        requested_protocol: selector,
        results,
        scan_warnings: detailed.then(|| snapshot.warnings.clone()),
    }
}

#[test]
#[ignore = "explicit performance evidence; root runs this alone after normal correctness gates"]
fn should_measure_equivalent_batch_index_against_the_frozen_v140_algorithm() {
    use std::time::Instant;
    for size in [1000_usize, 10000, 100000] {
        let snapshot = Snapshot {
            entries: (0..size).map(|index| json!({"protocol":if index % 5 == 0 {"Udp"} else {"Tcp"},"local_port":1024 + index % 4096,"state":if index % 3 == 0 {"Listen"} else {"Established"},"pid":100 + index % 997})).collect(),
            timestamp: "2026-10-18T00:00:00Z".to_string(),
            is_partial: false,
            scopes: vec![SnapshotScope { protocol: "Tcp".to_string(), status: "Complete".to_string() }, SnapshotScope { protocol: "Tcp".to_string(), status: "Complete".to_string() }, SnapshotScope { protocol: "Udp".to_string(), status: "Complete".to_string() }, SnapshotScope { protocol: "Udp".to_string(), status: "Complete".to_string() }],
            warnings: vec![],
        };
        for requested in [1_usize, 128, 1024] {
            let ports = (1024..1024 + requested as u16).collect::<Vec<_>>();
            for detailed in [false, true] {
                let baseline =
                    legacy_check_ports(&snapshot, ports.clone(), ProtocolSelector::Both, detailed);
                let candidate =
                    check_ports(&snapshot, ports.clone(), ProtocolSelector::Both, detailed);
                assert_eq!(
                    serde_json::to_value(baseline).unwrap(),
                    serde_json::to_value(candidate).unwrap()
                );
                let mut baseline_ms = Vec::new();
                let mut candidate_ms = Vec::new();
                for repeat in 0..6 {
                    let start = Instant::now();
                    std::hint::black_box(legacy_check_ports(
                        &snapshot,
                        ports.clone(),
                        ProtocolSelector::Both,
                        detailed,
                    ));
                    let old_time = start.elapsed().as_secs_f64() * 1000.0;
                    let start = Instant::now();
                    std::hint::black_box(check_ports(
                        &snapshot,
                        ports.clone(),
                        ProtocolSelector::Both,
                        detailed,
                    ));
                    let new_time = start.elapsed().as_secs_f64() * 1000.0;
                    if repeat > 0 {
                        baseline_ms.push(old_time);
                        candidate_ms.push(new_time);
                    }
                }
                baseline_ms.sort_by(f64::total_cmp);
                candidate_ms.sort_by(f64::total_cmp);
                println!(
                    "{}",
                    json!({"protocol":"portviewer-batch-index-v1","size":size,"requested":requested,"detailed":detailed,"warmups":1,"repeats":5,"baselineMs":baseline_ms,"candidateMs":candidate_ms,"baselineMedianMs":baseline_ms[2],"candidateMedianMs":candidate_ms[2],"baselineP95Ms":baseline_ms[4],"candidateP95Ms":candidate_ms[4],"exactJsonEqual":true})
                );
            }
        }
    }
}
