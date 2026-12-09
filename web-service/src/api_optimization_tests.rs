use super::*;

#[tokio::test(flavor = "current_thread")]
async fn should_keep_the_async_runtime_responsive_during_a_blocking_operation() {
    let (release, waiting) = std::sync::mpsc::channel();
    let (started, entered) = tokio::sync::oneshot::channel();
    let operation = tokio::spawn(run_blocking_task("fixture", "fixture", move || {
        started.send(()).unwrap();
        waiting
            .recv_timeout(std::time::Duration::from_secs(2))
            .unwrap();
        42
    }));
    entered.await.unwrap();
    tokio::time::timeout(
        std::time::Duration::from_millis(100),
        tokio::task::yield_now(),
    )
    .await
    .unwrap();
    release.send(()).unwrap();
    assert_eq!(operation.await.unwrap().unwrap(), 42);
}

#[tokio::test]
async fn should_preserve_domain_results_returned_by_a_blocking_operation() {
    let result = run_blocking_task("fixture", "fixture", || Err::<(), _>("domain failure"))
        .await
        .unwrap();
    assert_eq!(result, Err("domain failure"));
}

#[tokio::test]
async fn should_map_a_panicked_blocking_operation_to_its_existing_api_error_code() {
    let error = run_blocking_task("fixture_task_failed", "fixture", || panic!("test panic"))
        .await
        .unwrap_err();
    assert_eq!(error.status, StatusCode::INTERNAL_SERVER_ERROR);
    assert_eq!(error.code, "fixture_task_failed");
    assert!(error.message.contains("线程异常结束"));
}
