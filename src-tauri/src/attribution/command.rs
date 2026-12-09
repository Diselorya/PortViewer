use std::io::{self, Read};
use std::path::Path;
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{mpsc, Arc};
use std::thread;
use std::time::{Duration, Instant};

const OUTPUT_LIMIT: usize = 8 * 1024 * 1024;

#[derive(Debug)]
pub struct CommandOutput {
    pub stdout: Vec<u8>,
    pub stderr: Vec<u8>,
    pub success: bool,
}

/// 运行只读探测命令。命令不经过 shell，并对时长和输出量设硬上限。
pub fn run_limited(
    program: &Path,
    args: &[&str],
    timeout: Duration,
) -> Result<CommandOutput, String> {
    let program_label = program.display();
    let mut command = Command::new(program);
    command
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x0800_0000);
    }

    let mut child = command
        .spawn()
        .map_err(|error| format!("无法启动 {program_label}：{error}"))?;
    let stdout = child.stdout.take().ok_or("无法捕获命令标准输出")?;
    let stderr = child.stderr.take().ok_or("无法捕获命令错误输出")?;
    let stdout_reader = OutputReader::spawn(stdout);
    let stderr_reader = OutputReader::spawn(stderr);
    let deadline = Instant::now() + timeout;

    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break status,
            Ok(None) if Instant::now() < deadline => thread::sleep(Duration::from_millis(20)),
            Ok(None) => {
                let _ = child.kill();
                let _ = child.wait();
                return Err(format!(
                    "{program_label} 探测超时（{} ms）",
                    timeout.as_millis()
                ));
            }
            Err(error) => {
                let _ = child.kill();
                let _ = child.wait();
                return Err(format!("等待 {program_label} 失败：{error}"));
            }
        }
    };

    let stdout = stdout_reader.finish(deadline, "标准输出", program, timeout)?;
    let stderr = stderr_reader.finish(deadline, "错误输出", program, timeout)?;
    Ok(CommandOutput {
        stdout,
        stderr,
        success: status.success(),
    })
}

fn read_capped<R: Read>(mut reader: R, cancelled: &AtomicBool) -> io::Result<Vec<u8>> {
    let mut output = Vec::new();
    let mut buffer = [0_u8; 16 * 1024];
    let mut total = 0_usize;
    loop {
        if cancelled.load(Ordering::Acquire) {
            return Err(io::Error::new(io::ErrorKind::Interrupted, "探测读取已取消"));
        }
        let read = reader.read(&mut buffer)?;
        if read == 0 {
            break;
        }
        total = total.saturating_add(read);
        if output.len() < OUTPUT_LIMIT {
            let remaining = OUTPUT_LIMIT - output.len();
            output.extend_from_slice(&buffer[..read.min(remaining)]);
        }
    }
    if total > OUTPUT_LIMIT {
        Err(io::Error::new(
            io::ErrorKind::InvalidData,
            format!("探测输出超过 {} MiB 上限", OUTPUT_LIMIT / 1024 / 1024),
        ))
    } else {
        Ok(output)
    }
}

struct OutputReader {
    handle: Option<thread::JoinHandle<()>>,
    output: mpsc::Receiver<io::Result<Vec<u8>>>,
    cancelled: Arc<AtomicBool>,
}

impl OutputReader {
    #[cfg(windows)]
    fn spawn(reader: impl Read + Send + std::os::windows::io::AsRawHandle + 'static) -> Self {
        Self::start(move |cancelled| read_capped(PollingPipe { reader, cancelled }, cancelled))
    }

    #[cfg(not(windows))]
    fn spawn(reader: impl Read + Send + 'static) -> Self {
        Self::start(move |cancelled| read_capped(reader, cancelled))
    }

    fn start(read: impl FnOnce(&AtomicBool) -> io::Result<Vec<u8>> + Send + 'static) -> Self {
        let cancelled = Arc::new(AtomicBool::new(false));
        let reader_cancelled = Arc::clone(&cancelled);
        let (sender, output) = mpsc::channel();
        let handle = thread::spawn(move || {
            let _ = sender.send(read(&reader_cancelled));
        });
        Self {
            handle: Some(handle),
            output,
            cancelled,
        }
    }

    fn finish(
        self,
        deadline: Instant,
        label: &str,
        program: &Path,
        timeout: Duration,
    ) -> Result<Vec<u8>, String> {
        self.output
            .recv_timeout(deadline.saturating_duration_since(Instant::now()))
            .map_err(|error| match error {
                mpsc::RecvTimeoutError::Timeout => format!(
                    "{} 探测超时（{} ms）",
                    program.display(),
                    timeout.as_millis()
                ),
                mpsc::RecvTimeoutError::Disconnected => {
                    format!("读取{label}的线程异常结束")
                }
            })?
            .map_err(|error| format!("读取{label}失败：{error}"))
    }
}

impl Drop for OutputReader {
    fn drop(&mut self) {
        self.cancelled.store(true, Ordering::Release);
        let Some(handle) = self.handle.take() else {
            return;
        };
        #[cfg(windows)]
        {
            // PollingPipe never enters an empty blocking ReadFile. Cancellation
            // is observed within one 10 ms poll even if a descendant inherited
            // stdout/stderr and keeps the write end alive after its parent exits.
            while !handle.is_finished() {
                thread::sleep(Duration::from_millis(1));
            }
        }
        if handle.is_finished() {
            let _ = handle.join();
        }
    }
}

#[cfg(windows)]
struct PollingPipe<'a, R> {
    reader: R,
    cancelled: &'a AtomicBool,
}

#[cfg(windows)]
impl<R: Read + std::os::windows::io::AsRawHandle> Read for PollingPipe<'_, R> {
    fn read(&mut self, buffer: &mut [u8]) -> io::Result<usize> {
        use windows::Win32::Foundation::{ERROR_BROKEN_PIPE, ERROR_PIPE_NOT_CONNECTED, HANDLE};
        use windows::Win32::System::Pipes::PeekNamedPipe;

        if buffer.is_empty() {
            return Ok(0);
        }
        loop {
            if self.cancelled.load(Ordering::Acquire) {
                return Err(io::Error::new(io::ErrorKind::Interrupted, "探测读取已取消"));
            }
            let mut available = 0;
            // The read handle is owned by this reader thread and has exactly
            // one consumer. Only bytes already buffered are passed to Read.
            let peek = unsafe {
                PeekNamedPipe(
                    HANDLE(self.reader.as_raw_handle()),
                    None,
                    0,
                    None,
                    Some(&mut available),
                    None,
                )
            };
            if let Err(error) = peek {
                return if error.code() == ERROR_BROKEN_PIPE.to_hresult()
                    || error.code() == ERROR_PIPE_NOT_CONNECTED.to_hresult()
                {
                    Ok(0)
                } else {
                    Err(io::Error::other(error.to_string()))
                };
            }
            if available > 0 {
                let length = buffer.len().min(available as usize);
                return self.reader.read(&mut buffer[..length]);
            }
            thread::sleep(Duration::from_millis(10));
        }
    }
}

#[cfg(test)]
#[path = "command_optimization_tests.rs"]
mod optimization_tests;

pub fn utf8(bytes: &[u8]) -> String {
    String::from_utf8_lossy(bytes)
        .trim_start_matches('\u{feff}')
        .trim()
        .to_string()
}
