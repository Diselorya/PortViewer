use super::*;
use std::sync::atomic::AtomicBool;

#[test]
fn should_capture_successful_command_output_without_a_shell() {
    let executable = std::env::current_exe().unwrap();
    let output = run_limited(&executable, &["--list"], Duration::from_secs(5)).unwrap();
    assert!(output.success);
    assert!(!output.stdout.is_empty());
}

#[test]
fn should_reject_an_unavailable_executable() {
    let executable = std::env::temp_dir().join("portviewer-test-nonexistent-command-150.exe");
    assert!(run_limited(&executable, &[], Duration::from_millis(100))
        .unwrap_err()
        .contains("无法启动"));
}

#[test]
fn should_capture_stderr_and_preserve_an_unsuccessful_process_exit() {
    let executable = std::env::current_exe().unwrap();
    let output = run_limited(
        &executable,
        &[
            "--ignored",
            "--nocapture",
            "optimization_fixture_failed_command",
        ],
        Duration::from_secs(5),
    )
    .unwrap();
    assert!(!output.success);
    assert!(String::from_utf8_lossy(&output.stdout).contains("fixture stdout"));
    assert!(String::from_utf8_lossy(&output.stderr).contains("fixture stderr"));
}

#[test]
fn should_cancel_and_collect_a_real_pipe_that_exceeds_the_output_budget() {
    let executable = std::env::current_exe().unwrap();
    let started = Instant::now();
    let result = run_limited(
        &executable,
        &[
            "--ignored",
            "--nocapture",
            "optimization_fixture_large_output",
        ],
        Duration::from_secs(5),
    );
    assert!(result.unwrap_err().contains("上限"));
    assert!(started.elapsed() < Duration::from_secs(7));
}

#[test]
fn should_bound_inherited_stdout_and_stderr_by_the_original_deadline() {
    let executable = std::env::current_exe().unwrap();
    let started = Instant::now();
    let result = run_limited(
        &executable,
        &["--ignored", "--nocapture", "optimization_fixture_launcher"],
        Duration::from_millis(300),
    );
    assert!(
        result.is_err(),
        "an inherited pipe must not turn a bounded probe into an unbounded wait"
    );
    assert!(
        started.elapsed() < Duration::from_secs(2),
        "stdout/stderr readers outlived the overall probe deadline"
    );
}

#[test]
fn should_accept_an_output_exactly_at_the_existing_limit() {
    assert_eq!(
        read_capped(
            std::io::Cursor::new(vec![1; OUTPUT_LIMIT]),
            &AtomicBool::new(false)
        )
        .unwrap()
        .len(),
        OUTPUT_LIMIT
    );
}

#[test]
fn should_reject_output_larger_than_the_existing_limit() {
    assert!(read_capped(
        std::io::Cursor::new(vec![1; OUTPUT_LIMIT + 1]),
        &AtomicBool::new(false)
    )
    .is_err());
}

#[test]
fn should_stop_a_reader_when_its_probe_has_been_cancelled() {
    assert_eq!(
        read_capped(std::io::Cursor::new(vec![1; 100]), &AtomicBool::new(true))
            .unwrap_err()
            .kind(),
        std::io::ErrorKind::Interrupted
    );
}

#[test]
#[ignore = "only invoked as a static child-process fixture by the deadline regression"]
// The launcher must exit before its child to reproduce inherited stdout/stderr.
// The holder exits after three seconds; Windows reclaims its process resources.
#[allow(clippy::zombie_processes)]
fn optimization_fixture_launcher() {
    if !selected_fixture("optimization_fixture_launcher") {
        return;
    }
    let _child = Command::new(std::env::current_exe().unwrap())
        .args(["--ignored", "--nocapture", "optimization_fixture_holder"])
        .stdin(Stdio::null())
        .stdout(Stdio::inherit())
        .stderr(Stdio::inherit())
        .spawn()
        .unwrap();
}

#[test]
#[ignore = "only invoked as a bounded grandchild fixture inheriting stdout and stderr"]
fn optimization_fixture_holder() {
    if !selected_fixture("optimization_fixture_holder") {
        return;
    }
    thread::sleep(Duration::from_secs(3));
}

#[test]
#[ignore = "only invoked as a static unsuccessful command fixture"]
fn optimization_fixture_failed_command() {
    if !selected_fixture("optimization_fixture_failed_command") {
        return;
    }
    use std::io::Write;
    std::io::stdout().write_all(b"fixture stdout\n").unwrap();
    std::io::stdout().flush().unwrap();
    std::io::stderr().write_all(b"fixture stderr\n").unwrap();
    std::io::stderr().flush().unwrap();
    std::process::exit(7);
}

#[test]
#[ignore = "only invoked as a static bounded large-output fixture"]
fn optimization_fixture_large_output() {
    if !selected_fixture("optimization_fixture_large_output") {
        return;
    }
    use std::io::Write;
    std::io::stdout()
        .write_all(&vec![b'x'; OUTPUT_LIMIT + 1])
        .unwrap();
    std::io::stdout().flush().unwrap();
}

fn selected_fixture(name: &str) -> bool {
    std::env::args().any(|argument| argument == name)
}
