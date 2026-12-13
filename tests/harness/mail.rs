//! An SMTP sink for the HTTP tests: it accepts plain SMTP, keeps every message
//! it is given, and can refuse the next connection to prove a retry.

use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::Duration;

use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::Mutex;

/// One message the sink accepted.
#[derive(Debug, Clone)]
pub struct CapturedMail {
    /// The address in `RCPT TO`.
    pub recipient: String,
    /// The `Subject` header.
    pub subject: String,
    /// Everything after the headers.
    pub body: String,
}

/// The sink: its port, the mail it has, and how many connections to refuse.
pub struct MailSink {
    port: u16,
    mail: Arc<Mutex<Vec<CapturedMail>>>,
    refuse: Arc<AtomicUsize>,
}

impl MailSink {
    /// Listen on a free loopback port and take mail until the test ends.
    pub async fn start() -> Self {
        let listener = TcpListener::bind(("127.0.0.1", 0))
            .await
            .expect("a loopback SMTP port");
        let port = listener.local_addr().expect("the sink's address").port();
        let mail = Arc::new(Mutex::new(Vec::new()));
        let refuse = Arc::new(AtomicUsize::new(0));

        let accepted = Arc::clone(&mail);
        let refusing = Arc::clone(&refuse);
        tokio::spawn(async move {
            loop {
                let Ok((stream, _)) = listener.accept().await else {
                    return;
                };
                let mail = Arc::clone(&accepted);
                let refuse = Arc::clone(&refusing);
                tokio::spawn(async move {
                    if refuse
                        .try_update(Ordering::SeqCst, Ordering::SeqCst, |n| n.checked_sub(1))
                        .is_ok()
                    {
                        let mut stream = stream;
                        let _ = stream.write_all(b"421 try again later\r\n").await;
                        return;
                    }
                    serve(stream, mail).await;
                });
            }
        });

        Self { port, mail, refuse }
    }

    /// The port the backend must send to.
    pub fn port(&self) -> u16 {
        self.port
    }

    /// Refuse the next `count` connections, as a relay outage does.
    pub fn refuse_next(&self, count: usize) {
        self.refuse.store(count, Ordering::SeqCst);
    }

    /// Every message sent to `recipient` so far.
    pub async fn to(&self, recipient: &str) -> Vec<CapturedMail> {
        self.mail
            .lock()
            .await
            .iter()
            .filter(|mail| mail.recipient.eq_ignore_ascii_case(recipient))
            .cloned()
            .collect()
    }

    /// Wait for one message to `recipient`, failing the test after `timeout`.
    pub async fn wait_for(&self, recipient: &str, timeout: Duration) -> CapturedMail {
        self.wait_for_count(recipient, 1, timeout).await.remove(0)
    }

    /// Wait until `count` messages have reached `recipient`.
    pub async fn wait_for_count(
        &self,
        recipient: &str,
        count: usize,
        timeout: Duration,
    ) -> Vec<CapturedMail> {
        let deadline = tokio::time::Instant::now() + timeout;
        loop {
            let found = self.to(recipient).await;
            if found.len() >= count {
                return found;
            }
            assert!(
                tokio::time::Instant::now() < deadline,
                "the sink got {} of {count} mails for {recipient}",
                found.len()
            );
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
    }
}

/// The token in a mail body's link, as the test reads and follows it.
pub fn link_token(body: &str) -> String {
    body.split("#token=")
        .nth(1)
        .and_then(|rest| rest.split(['\r', '\n', ' ', ')']).next())
        .expect("the mail holds a link")
        .to_string()
}

/// The token in a verification body's link.
pub fn verification_token(body: &str) -> String {
    link_token(body)
}

async fn serve(stream: TcpStream, mail: Arc<Mutex<Vec<CapturedMail>>>) {
    let (read, mut write) = stream.into_split();
    let mut reader = BufReader::new(read);
    let mut recipient = String::new();
    let mut line = String::new();

    let _ = write.write_all(b"220 sink ready\r\n").await;
    loop {
        line.clear();
        if reader.read_line(&mut line).await.unwrap_or(0) == 0 {
            return;
        }
        let upper = line.to_ascii_uppercase();
        let reply: &[u8] = if upper.starts_with("EHLO") || upper.starts_with("HELO") {
            b"250 sink\r\n"
        } else if upper.starts_with("MAIL FROM") {
            recipient.clear();
            b"250 ok\r\n"
        } else if upper.starts_with("RCPT TO") {
            recipient = line
                .split_once(':')
                .map_or("", |(_, rest)| rest)
                .trim()
                .trim_matches(['<', '>'])
                .to_string();
            b"250 ok\r\n"
        } else if upper.trim_end() == "DATA" {
            let _ = write.write_all(b"354 go ahead\r\n").await;
            let mut raw = String::new();
            loop {
                let mut data_line = String::new();
                if reader.read_line(&mut data_line).await.unwrap_or(0) == 0 {
                    return;
                }
                if data_line == ".\r\n" || data_line == ".\n" {
                    break;
                }
                raw.push_str(&data_line);
            }
            mail.lock().await.push(parse(&recipient, &raw));
            b"250 queued\r\n"
        } else if upper.trim_end() == "QUIT" {
            let _ = write.write_all(b"221 bye\r\n").await;
            return;
        } else {
            b"250 ok\r\n"
        };
        if write.write_all(reply).await.is_err() {
            return;
        }
    }
}

fn parse(recipient: &str, raw: &str) -> CapturedMail {
    let (headers, body) = raw
        .split_once("\r\n\r\n")
        .or_else(|| raw.split_once("\n\n"))
        .unwrap_or((raw, ""));
    let subject = headers
        .lines()
        .find_map(|line| {
            line.strip_prefix("Subject:")
                .or_else(|| line.strip_prefix("subject:"))
        })
        .map_or(String::new(), |value| value.trim().to_string());
    // lettre quotes a long body and soft-wraps it; a mail client decodes it,
    // so the sink does too before the test reads the link.
    let quoted = headers.lines().any(|line| {
        line.to_ascii_lowercase()
            .starts_with("content-transfer-encoding: quoted-printable")
    });
    let body = if quoted {
        decode_quoted_printable(body)
    } else {
        body.to_string()
    };
    CapturedMail {
        recipient: recipient.to_string(),
        subject,
        body,
    }
}

fn decode_quoted_printable(input: &str) -> String {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut index = 0;
    while index < bytes.len() {
        if bytes[index] != b'=' {
            out.push(bytes[index]);
            index += 1;
            continue;
        }
        if bytes.get(index + 1) == Some(&b'\r') && bytes.get(index + 2) == Some(&b'\n') {
            index += 3;
        } else if bytes.get(index + 1) == Some(&b'\n') {
            index += 2;
        } else if let (Some(high), Some(low)) = (bytes.get(index + 1), bytes.get(index + 2)) {
            let hex = [*high, *low];
            if let Ok(text) = std::str::from_utf8(&hex)
                && let Ok(byte) = u8::from_str_radix(text, 16)
            {
                out.push(byte);
                index += 3;
            } else {
                out.push(bytes[index]);
                index += 1;
            }
        } else {
            out.push(bytes[index]);
            index += 1;
        }
    }
    String::from_utf8_lossy(&out).into_owned()
}
