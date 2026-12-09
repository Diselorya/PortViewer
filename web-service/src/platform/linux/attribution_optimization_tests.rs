use super::*;

#[test]
fn should_skip_ancestor_reads_for_ordinary_system_programs() {
    let process = Process {
        name: "sshd".to_string(),
        ..Default::default()
    };
    let mut calls = 0;
    assert_eq!(
        read_runtime_npm_script(&process, 123, |_| {
            calls += 1;
            Some("unused".to_string())
        }),
        None
    );
    assert_eq!(calls, 0);
}

#[test]
fn should_read_ancestor_evidence_once_for_supported_node_and_python_runtimes() {
    for name in [
        "node",
        "nodejs",
        "bun",
        "deno",
        "python3.12",
        "uvicorn",
        "gunicorn",
        "hypercorn",
    ] {
        let process = Process {
            name: name.to_string(),
            ..Default::default()
        };
        let mut calls = 0;
        let script = read_runtime_npm_script(&process, 123, |pid| {
            assert_eq!(pid, 123);
            calls += 1;
            Some("start".to_string())
        });
        assert_eq!(script.as_deref(), Some("start"));
        assert_eq!(calls, 1);
    }
}

#[test]
fn should_use_the_executable_basename_when_a_runtime_changes_its_title() {
    let process = Process {
        name: "my-product-worker".to_string(),
        exe: Some(PathBuf::from("/usr/bin/node")),
        ..Default::default()
    };
    assert_eq!(
        read_runtime_npm_script(&process, 1, |_| Some("production".to_string())),
        Some("production".to_string())
    );
}

#[test]
fn should_not_treat_a_system_executable_with_a_runtime_title_as_a_runtime() {
    let process = Process {
        name: "node".to_string(),
        exe: Some(PathBuf::from("/usr/bin/sshd")),
        ..Default::default()
    };
    let mut calls = 0;
    assert_eq!(
        read_runtime_npm_script(&process, 1, |_| {
            calls += 1;
            None
        }),
        None
    );
    assert_eq!(calls, 0);
}

#[test]
fn should_preserve_missing_runtime_ancestor_evidence() {
    let process = Process {
        name: "python3".to_string(),
        ..Default::default()
    };
    assert_eq!(read_runtime_npm_script(&process, 1, |_| None), None);
}

#[cfg(target_os = "linux")]
#[test]
fn should_close_its_owned_pipe_descriptor_when_a_reader_is_dropped() {
    use std::os::fd::AsRawFd;
    let mut child = Command::new("/bin/sh")
        .args(["-c", "sleep 3"])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .unwrap();
    let stdout = child.stdout.take().unwrap();
    let descriptor = stdout.as_raw_fd();
    let fd_path = PathBuf::from(format!("/proc/self/fd/{descriptor}"));
    let owned_pipe = fs::read_link(&fd_path).unwrap();
    let reader = CommandReader::spawn(stdout).unwrap();
    let started = Instant::now();
    drop(reader);
    assert!(started.elapsed() < Duration::from_secs(1));
    assert_ne!(fs::read_link(&fd_path).ok(), Some(owned_pipe));
    let _ = child.kill();
    let _ = child.wait();
}

#[test]
fn should_stop_a_linux_command_reader_after_cancellation() {
    let result = read_command_output(&mut std::io::Cursor::new(b"output"), &AtomicBool::new(true));
    assert_eq!(result.unwrap_err().kind(), io::ErrorKind::Interrupted);
}

#[test]
fn should_keep_the_existing_linux_command_output_budget_boundary() {
    let exact = read_command_output(
        &mut std::io::Cursor::new(vec![1; OUTPUT_LIMIT as usize]),
        &AtomicBool::new(false),
    )
    .unwrap();
    assert_eq!(exact.len(), OUTPUT_LIMIT as usize);
    let overflow = read_command_output(
        &mut std::io::Cursor::new(vec![1; OUTPUT_LIMIT as usize + 1]),
        &AtomicBool::new(false),
    )
    .unwrap();
    assert_eq!(overflow.len(), OUTPUT_LIMIT as usize + 1);
}

#[cfg(target_os = "linux")]
#[test]
fn should_preserve_success_and_nonzero_exit_of_real_linux_commands() {
    assert_eq!(
        run_path(Path::new("/bin/sh"), &strings(&["-c", "printf fixture"])).unwrap(),
        b"fixture"
    );
    assert!(matches!(
        run_path(Path::new("/bin/sh"), &strings(&["-c", "exit 7"])),
        Err(CommandError::Failed)
    ));
}
