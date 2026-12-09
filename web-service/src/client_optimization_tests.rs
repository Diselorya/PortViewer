use super::*;
use std::io::{Read, Write};
use std::net::TcpListener;
use std::thread::{self, JoinHandle};

fn fixture_response(header: &str, body: Vec<u8>) -> (String, JoinHandle<()>) {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let address = listener.local_addr().unwrap();
    let header = header.to_string();
    let worker = thread::spawn(move || {
        let (mut stream, _) = listener.accept().unwrap();
        stream
            .set_read_timeout(Some(Duration::from_secs(3)))
            .unwrap();
        let mut request = [0_u8; 4096];
        let mut received = 0;
        loop {
            assert!(
                received < request.len(),
                "fixture request headers exceed the 4096-byte budget"
            );
            let count = stream.read(&mut request[received..]).unwrap();
            assert_ne!(
                count, 0,
                "client closed before sending complete fixture request headers"
            );
            received += count;
            if request[..received]
                .windows(4)
                .any(|bytes| bytes == b"\r\n\r\n")
            {
                break;
            }
        }
        if stream.write_all(header.as_bytes()).is_ok() {
            let _ = stream.write_all(&body);
        }
    });
    (format!("http://{address}/"), worker)
}

fn http() -> reqwest::Client {
    reqwest::Client::builder()
        .no_proxy()
        .timeout(Duration::from_secs(5))
        .build()
        .unwrap()
}

#[tokio::test]
async fn should_accept_exactly_four_mib_without_content_length() {
    let bytes = vec![b'x'; MAX_RESPONSE_BYTES as usize];
    let (url, worker) = fixture_response(
        "HTTP/1.1 200 OK\r\nConnection: close\r\n\r\n",
        bytes.clone(),
    );
    let response = http().get(url).send().await.unwrap();
    assert_eq!(read_response_limited(response).await.unwrap(), bytes);
    worker.join().unwrap();
}

#[tokio::test]
async fn should_reject_oversized_bodies_without_content_length() {
    let (url, worker) = fixture_response(
        "HTTP/1.1 200 OK\r\nConnection: close\r\n\r\n",
        vec![b'x'; MAX_RESPONSE_BYTES as usize + 1],
    );
    let response = http().get(url).send().await.unwrap();
    assert!(read_response_limited(response)
        .await
        .unwrap_err()
        .contains("4 MiB"));
    worker.join().unwrap();
}

#[tokio::test]
async fn should_reject_oversized_announced_length_before_reading_a_body() {
    let (url, worker) = fixture_response(
        &format!(
            "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
            MAX_RESPONSE_BYTES + 1
        ),
        vec![],
    );
    let response = http().get(url).send().await.unwrap();
    assert!(read_response_limited(response)
        .await
        .unwrap_err()
        .contains("4 MiB"));
    worker.join().unwrap();
}

#[tokio::test]
async fn should_read_valid_chunked_json_without_requiring_content_length() {
    let (url, worker) = fixture_response(
        "HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\nConnection: close\r\n\r\n",
        b"7\r\n{\"a\":1}\r\n0\r\n\r\n".to_vec(),
    );
    let response = http().get(url).send().await.unwrap();
    assert_eq!(
        read_response_limited(response).await.unwrap(),
        br#"{"a":1}"#
    );
    worker.join().unwrap();
}

#[tokio::test]
async fn should_reject_a_truncated_http_body() {
    let (url, worker) = fixture_response(
        "HTTP/1.1 200 OK\r\nContent-Length: 100\r\nConnection: close\r\n\r\n",
        b"short".to_vec(),
    );
    let response = http().get(url).send().await.unwrap();
    assert!(read_response_limited(response)
        .await
        .unwrap_err()
        .contains("无法读取"));
    worker.join().unwrap();
}

#[tokio::test]
async fn should_preserve_api_error_envelope_messages() {
    let body = br#"{"code":"permission_denied","error":"denied"}"#.to_vec();
    let (url, worker) = fixture_response(
        &format!(
            "HTTP/1.1 403 Forbidden\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
            body.len()
        ),
        body,
    );
    let client = ApiClient {
        base: Url::parse(&url).unwrap(),
        http: http(),
        token: None,
    };
    let error = client
        .execute::<serde_json::Value>(client.http.get(url))
        .await
        .unwrap_err();
    assert!(error.contains("HTTP 403：permission_denied：denied"));
    worker.join().unwrap();
}

#[tokio::test]
async fn should_report_malformed_json_after_a_successful_bounded_read() {
    let (url, worker) = fixture_response(
        "HTTP/1.1 200 OK\r\nContent-Length: 1\r\nConnection: close\r\n\r\n",
        vec![b'{'],
    );
    let client = ApiClient {
        base: Url::parse(&url).unwrap(),
        http: http(),
        token: None,
    };
    assert!(client
        .execute::<serde_json::Value>(client.http.get(url))
        .await
        .unwrap_err()
        .contains("响应格式无效"));
    worker.join().unwrap();
}
