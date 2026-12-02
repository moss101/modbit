//! QUAL-PX-050 (CLI and desktop client): the queue and interrupt commands give
//! the same results from the headless CLI as from the desktop's client.
//!
//! One Core, two tasks with the same goal, the same scripted model and the same
//! steps. One task is driven by the real `modbit-cli` binary (`task steer`,
//! `queue edit | move | remove | list | send-now`); the other by a Desktop-kind
//! protocol client sending the commands the desktop's main process sends
//! (`QueueInput`, `EditQueuedInput`, `ReorderQueuedInput`, `RemoveQueuedInput`,
//! `ListQueuedInputs`, `SendQueuedInputNow`). Each task's first turn runs a
//! long command, so the queue is changed while the run is busy. Send now
//! cancels the command through the broker and starts the next turn from the
//! sent input; the edited input then drains as its own turn; the deleted one
//! never runs. Compared between the two: the queue after the changes, the
//! queue once the run has stopped, the Core's queue and interrupt events, and
//! the inputs each model request carried.
#![cfg(unix)]

use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use modbit_protocol::client::Client;
use modbit_protocol::local::{ReadyLine, decode_hex};
use modbit_protocol::v1::{
    AcquireSessionLease, ClientKind, CommandEnvelope, CreateSession, CreateTask, EditQueuedInput,
    GetTaskStatus, Id, InputQueued, InterruptAccepted, ListQueuedInputs, QueueInput,
    QueuedInputChanged, QueuedInputList, RemoveQueuedInput, ReorderQueuedInput, RepositoryTrusted,
    SendQueuedInputNow, SessionCreated, SessionLeaseAcquired, StartTask, TaskCreated,
    TaskRunStarted, TaskStatus, TrustRepository,
};
use prost::Message;
use serde_json::{Value, json};

const GOAL: &str = "wait for the command, then take the queued messages";

struct Cli {
    data_dir: PathBuf,
    core: PathBuf,
    env: Vec<(String, String)>,
}

impl Cli {
    fn run(&self, args: &[&str]) -> (i32, String, String) {
        let out = Command::new(env!("CARGO_BIN_EXE_modbit-cli"))
            .env("MODBIT_CORE_BIN", &self.core)
            .envs(self.env.iter().map(|(k, v)| (k.as_str(), v.as_str())))
            .arg("--data-dir")
            .arg(&self.data_dir)
            .args(args)
            .output()
            .unwrap();
        (
            out.status.code().unwrap_or(-1),
            String::from_utf8_lossy(&out.stdout).to_string(),
            String::from_utf8_lossy(&out.stderr).to_string(),
        )
    }

    fn ok(&self, args: &[&str]) -> String {
        let (code, out, err) = self.run(args);
        assert_eq!(code, 0, "{args:?}\n{out}{err}");
        out
    }
}

fn core_bin() -> PathBuf {
    let cli = PathBuf::from(env!("CARGO_BIN_EXE_modbit-cli"));
    let core = cli.parent().unwrap().join("modbit-core");
    assert!(
        core.exists(),
        "{} (build modbit-core first)",
        core.display()
    );
    core
}

/// A scripted OpenAI-compatible model that keeps every request body. Its first
/// reply (no tool result yet) runs `argv`; every later one is text only.
fn scripted_model(argv: Vec<String>) -> (String, Arc<Mutex<Vec<Value>>>) {
    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let port = listener.local_addr().unwrap().port();
    let seen = Arc::new(Mutex::new(Vec::new()));
    let seen2 = Arc::clone(&seen);
    std::thread::spawn(move || {
        for stream in listener.incoming() {
            let Ok(mut s) = stream else { break };
            let seen = Arc::clone(&seen2);
            let argv = argv.clone();
            std::thread::spawn(move || {
                let mut buf = Vec::new();
                let mut tmp = [0u8; 4096];
                let (head_end, len) = loop {
                    let n = s.read(&mut tmp).unwrap_or(0);
                    if n == 0 {
                        return;
                    }
                    buf.extend_from_slice(&tmp[..n]);
                    if let Some(pos) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
                        let head = String::from_utf8_lossy(&buf[..pos]).to_string();
                        let len = head
                            .lines()
                            .find_map(|l| {
                                let (k, v) = l.split_once(':')?;
                                k.eq_ignore_ascii_case("content-length")
                                    .then(|| v.trim().parse::<usize>().ok())
                                    .flatten()
                            })
                            .unwrap_or(0);
                        break (pos + 4, len);
                    }
                };
                while buf.len() < head_end + len {
                    let n = s.read(&mut tmp).unwrap_or(0);
                    if n == 0 {
                        break;
                    }
                    buf.extend_from_slice(&tmp[..n]);
                }
                let body: Value =
                    serde_json::from_slice(&buf[head_end..head_end + len]).unwrap_or_default();
                let results = body["messages"]
                    .as_array()
                    .map(|m| m.iter().filter(|x| x["role"] == "tool").count())
                    .unwrap_or(0);
                seen.lock().unwrap().push(body);
                let mut frames: Vec<String> = Vec::new();
                let finish = if results == 0 {
                    frames.push(json!({"id":"c","model":"scripted","choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"id":"call_0_0","type":"function","function":{"name":"shell.exec","arguments":json!({"argv": argv}).to_string()}}]},"finish_reason":null}]}).to_string());
                    "tool_calls"
                } else {
                    frames.push(json!({"id":"c","model":"scripted","choices":[{"index":0,"delta":{"content":"noted"},"finish_reason":null}]}).to_string());
                    "stop"
                };
                frames.push(json!({"id":"c","model":"scripted","choices":[{"index":0,"delta":{},"finish_reason":finish}],"usage":{"prompt_tokens":10,"completion_tokens":5}}).to_string());
                let mut payload = String::new();
                for f in frames {
                    payload.push_str(&format!("data: {f}\n\n"));
                }
                payload.push_str("data: [DONE]\n\n");
                let _ = s.write_all(format!("HTTP/1.1 200 OK\r\ncontent-type: text/event-stream\r\ncontent-length: {}\r\n\r\n{payload}", payload.len()).as_bytes());
                let _ = s.flush();
            });
        }
    });
    (format!("http://127.0.0.1:{port}"), seen)
}

fn git(dir: &Path, args: &[&str]) {
    assert!(
        Command::new("git")
            .arg("-C")
            .arg(dir)
            .args(args)
            .status()
            .unwrap()
            .success()
    );
}

fn repo(parent: &Path) -> String {
    let repo = parent.join("repo");
    std::fs::create_dir_all(&repo).unwrap();
    std::fs::write(repo.join("a.txt"), "a\n").unwrap();
    git(&repo, &["init", "-q", "-b", "main"]);
    git(&repo, &["add", "-A"]);
    git(
        &repo,
        &[
            "-c",
            "user.name=t",
            "-c",
            "user.email=t@e",
            "commit",
            "-q",
            "-m",
            "base",
        ],
    );
    repo.canonicalize().unwrap().to_string_lossy().into_owned()
}

fn command_running(needle: &str) -> bool {
    Command::new("pgrep")
        .args(["-f", needle])
        .output()
        .map(|o| !o.stdout.is_empty())
        .unwrap_or(false)
}

fn wait_for_command(needle: &str, running: bool) {
    let deadline = Instant::now() + Duration::from_secs(60);
    while command_running(needle) != running {
        assert!(
            Instant::now() < deadline,
            "`{needle}` running={running} within 60 s"
        );
        std::thread::sleep(Duration::from_millis(50));
    }
}

/// One queued input as both surfaces read it.
#[derive(Debug, PartialEq, Eq)]
struct Item {
    id: String,
    mode: String,
    state: String,
    edited: bool,
    sent_now: bool,
    text: String,
}

/// The CLI's `queue list` lines: `  <pos> <id> <mode> [<state>][ edited][ sent-now] <text>`.
fn items_of_cli(out: &str) -> Vec<Item> {
    out.lines()
        .skip(1)
        .map(|l| {
            let mut w = l.split_whitespace();
            let _position = w.next().unwrap();
            let id = w.next().unwrap().to_owned();
            let mode = w.next().unwrap().to_owned();
            let state = w
                .next()
                .unwrap()
                .trim_start_matches('[')
                .trim_end_matches(']')
                .to_owned();
            let rest: Vec<&str> = w.collect();
            let edited = rest.first() == Some(&"edited");
            let after_edited = usize::from(edited);
            let sent_now = rest.get(after_edited) == Some(&"sent-now");
            let text = rest[after_edited + usize::from(sent_now)..].join(" ");
            Item {
                id,
                mode,
                state,
                edited,
                sent_now,
                text,
            }
        })
        .collect()
}

fn items_of(list: &QueuedInputList) -> Vec<Item> {
    list.items
        .iter()
        .map(|i| Item {
            id: i.input_id.clone(),
            mode: i.mode.clone(),
            state: i.state.clone(),
            edited: i.edited,
            sent_now: i.sent_now,
            text: i.text.lines().next().unwrap_or_default().to_owned(),
        })
        .collect()
}

/// The task's queue and interrupt events, as the CLI's `events tail --json`
/// prints them, without the ids a client mints (the interrupt id).
fn queue_events(cli: &Cli, session: &str, task: &str) -> Vec<String> {
    let out = cli.ok(&[
        "events",
        "tail",
        "--session",
        session,
        "--after",
        "0",
        "--count",
        "5000",
        "--json",
    ]);
    out.lines()
        .map(|l| serde_json::from_str::<Value>(l).unwrap())
        .filter(|e| e["task_id"] == task)
        .filter(|e| {
            [
                "TaskInputQueued",
                "TaskInputEdited",
                "TaskInputRemoved",
                "TaskInputReordered",
                "TaskInterruptRequested",
                "TaskInterruptApplied",
                "TaskSteered",
            ]
            .contains(&e["event_type"].as_str().unwrap_or_default())
        })
        .map(|e| {
            let mut p = e["payload"].clone();
            if let Value::Object(m) = &mut p {
                m.remove("interrupt_id");
            }
            format!("{} {p}", e["event_type"].as_str().unwrap())
        })
        .collect()
}

/// The labelled inputs (`[MODE] text`) each model request carried.
fn inputs_of(bodies: &[Value]) -> Vec<Vec<String>> {
    bodies
        .iter()
        .map(|b| {
            b["messages"]
                .as_array()
                .into_iter()
                .flatten()
                .filter(|m| m["role"] == "user")
                .filter_map(|m| m["content"].as_str())
                .filter(|t| t.starts_with('['))
                .map(str::to_owned)
                .collect()
        })
        .collect()
}

fn line_field<'a>(out: &'a str, key: &str) -> &'a str {
    out.split_whitespace()
        .find_map(|w| w.strip_prefix(&format!("{key}=")))
        .unwrap_or_else(|| panic!("no `{key}` in `{out}`"))
}

/// What one surface's drive produced.
#[derive(Debug, PartialEq, Eq)]
struct Outcome {
    after_changes: Vec<Item>,
    send_now_kind: String,
    after_stop: Vec<Item>,
    events: Vec<String>,
    inputs: Vec<Vec<String>>,
}

fn envelope(command_type: &str, payload: Vec<u8>, generation: Option<u64>) -> CommandEnvelope {
    CommandEnvelope {
        command_id: Some(Id {
            value: (0..16).map(|_| rand::random::<u8>()).collect(),
        }),
        tenant_id: None,
        user_id: None,
        session_id: None,
        aggregate_id: None,
        expected_generation: generation,
        command_type: command_type.into(),
        schema_version: 1,
        payload,
        issued_at: None,
    }
}

async fn cmd<R: Message + Default>(
    c: &mut Client,
    ty: &str,
    msg: impl Message,
    g: Option<u64>,
) -> R {
    let ack = c
        .command(envelope(ty, msg.encode_to_vec(), g))
        .await
        .unwrap_or_else(|e| panic!("{ty}: {e}"));
    Client::result(&ack).unwrap()
}

fn hex(id: &Id) -> String {
    id.value.iter().map(|b| format!("{b:02x}")).collect()
}

#[test]
fn qual_px_050_the_queue_commands_give_the_same_results_from_the_cli_and_the_desktop_client() {
    struct Reap(String);
    impl Drop for Reap {
        fn drop(&mut self) {
            let _ = Command::new("pkill").args(["-f", &self.0]).status();
        }
    }
    // A duration no other run uses, so the command found is this test's own.
    let secs = (8000 + rand::random::<u16>() % 1000).to_string();
    let needle = format!("sleep {secs}");
    let _reap = Reap(needle.clone());
    let tmp = tempfile::tempdir().unwrap();
    let data_dir = tmp.path().join("profile");
    std::fs::create_dir_all(&data_dir).unwrap();
    let root = repo(tmp.path());
    let (base, seen) = scripted_model(vec!["sleep".into(), secs.clone()]);
    let cli = Cli {
        data_dir: data_dir.clone(),
        core: core_bin(),
        env: vec![
            ("MODBIT_OPENAI_BASE_URL".into(), base),
            ("OPENAI_API_KEY".into(), String::new()),
            ("ANTHROPIC_API_KEY".into(), String::new()),
        ],
    };

    // ---- the headless CLI ----
    let sid = cli
        .ok(&["session", "create"])
        .trim()
        .strip_prefix("session ")
        .unwrap()
        .to_owned();
    // Both sessions trust the repository, as a person does before a task runs
    // there (the desktop's StartTask requires it).
    let out = cli.ok(&["workspace", "trust", "--session", &sid, &root]);
    assert!(out.contains("scope=repository"), "{out}");
    let tid = cli
        .ok(&[
            "task",
            "create",
            "--session",
            &sid,
            "--workspace",
            &root,
            "--profile",
            "local_trusted",
            GOAL,
        ])
        .trim()
        .strip_prefix("task ")
        .unwrap()
        .to_owned();
    cli.ok(&[
        "task",
        "run",
        "--session",
        &sid,
        "--task",
        &tid,
        "--endpoint",
        "openai",
        "--model",
        "gpt-5-mini",
        "--max-no-progress-turns",
        "3",
    ]);
    wait_for_command(&needle, true);
    for (id, text) in [("a", "first"), ("b", "second"), ("c", "third")] {
        let out = cli.ok(&[
            "task",
            "steer",
            "--session",
            &sid,
            "--task",
            &tid,
            "--mode",
            "FOLLOW_UP",
            "--input-id",
            id,
            text,
        ]);
        assert!(out.contains("mode=FOLLOW_UP"), "{out}");
    }
    let q = |verb: &str, extra: &[&str]| {
        let mut args = vec!["queue", verb, "--session", &sid, "--task", &tid];
        args.extend_from_slice(extra);
        cli.ok(&args)
    };
    q("edit", &["--input", "b", "second,", "edited"]);
    q("move", &["--input", "c", "--before", "a"]);
    q("remove", &["--input", "a"]);
    let after_changes = items_of_cli(&cli.ok(&["queue", "list", "--task", &tid]));
    let sent = q("send-now", &["--input", "c"]);
    assert_eq!(line_field(&sent, "run_alive"), "true", "{sent}");
    let send_now_kind = line_field(&sent, "kind").to_owned();
    // The command is cancelled through the broker, not waited out.
    wait_for_command(&needle, false);
    let deadline = Instant::now() + Duration::from_secs(90);
    loop {
        // Its exit code reports the task's state (4 while it runs).
        let (_, st, _) = cli.run(&["task", "status", "--task", &tid]);
        if line_field(&st, "loop_alive") == "false" {
            break;
        }
        assert!(
            Instant::now() < deadline,
            "the CLI's run never stopped: {st}"
        );
        std::thread::sleep(Duration::from_millis(200));
    }
    let after_stop = items_of_cli(&cli.ok(&["queue", "list", "--task", &tid, "--all"]));
    let cli_bodies = seen.lock().unwrap().clone();
    let headless = Outcome {
        after_changes,
        send_now_kind,
        after_stop,
        events: queue_events(&cli, &sid, &tid),
        inputs: inputs_of(&cli_bodies),
    };

    // ---- the desktop's client, on the Core the CLI started ----
    let ready = ReadyLine::parse(
        std::fs::read_to_string(data_dir.join("core.ready"))
            .expect("the CLI's Core left a ready line")
            .trim(),
    )
    .expect("ready line");
    let secret = decode_hex(&ready.boot_secret_hex).expect("boot secret");
    let rt = tokio::runtime::Builder::new_multi_thread()
        .enable_all()
        .build()
        .unwrap();
    let (dsid, dtid, after_changes, send_now_kind, after_stop) = rt.block_on(async {
        let mut c = Client::connect(&ready.endpoint, &secret, ClientKind::Desktop, "test")
            .await
            .expect("connect");
        let s: SessionCreated = cmd(
            &mut c,
            "CreateSession",
            CreateSession { space_id: None },
            None,
        )
        .await;
        let session = s.session_id.unwrap();
        let lease: SessionLeaseAcquired = cmd(
            &mut c,
            "AcquireSessionLease",
            AcquireSessionLease {
                session_id: Some(session.clone()),
                owner: "desktop test".into(),
            },
            None,
        )
        .await;
        let g = Some(lease.lease_generation);
        let _: RepositoryTrusted = cmd(
            &mut c,
            "TrustRepository",
            TrustRepository {
                session_id: Some(session.clone()),
                workspace_root: root.clone(),
                scope: "repository".into(),
            },
            g,
        )
        .await;
        let t: TaskCreated = cmd(
            &mut c,
            "CreateTask",
            CreateTask {
                session_id: Some(session.clone()),
                goal_text: GOAL.into(),
                execution_profile: "local_trusted".into(),
                origin: "desktop".into(),
                workspace_root: root.clone(),
                ..Default::default()
            },
            g,
        )
        .await;
        let task = t.task_id.unwrap();
        let _: TaskRunStarted = cmd(
            &mut c,
            "StartTask",
            StartTask {
                task_id: Some(task.clone()),
                endpoint: "openai".into(),
                model: "gpt-5-mini".into(),
                max_no_progress_turns: 3,
                ..Default::default()
            },
            g,
        )
        .await;
        wait_for_command(&needle, true);
        for (id, text) in [("a", "first"), ("b", "second"), ("c", "third")] {
            let _: InputQueued = cmd(
                &mut c,
                "QueueInput",
                QueueInput {
                    task_id: Some(task.clone()),
                    input_id: id.into(),
                    mode: "FOLLOW_UP".into(),
                    text: text.into(),
                },
                g,
            )
            .await;
        }
        let _: QueuedInputChanged = cmd(
            &mut c,
            "EditQueuedInput",
            EditQueuedInput {
                task_id: Some(task.clone()),
                input_id: "b".into(),
                text: "second, edited".into(),
                mode: String::new(),
                model: String::new(),
            },
            g,
        )
        .await;
        let _: QueuedInputChanged = cmd(
            &mut c,
            "ReorderQueuedInput",
            ReorderQueuedInput {
                task_id: Some(task.clone()),
                input_id: "c".into(),
                before_input_id: "a".into(),
            },
            g,
        )
        .await;
        let _: QueuedInputChanged = cmd(
            &mut c,
            "RemoveQueuedInput",
            RemoveQueuedInput {
                task_id: Some(task.clone()),
                input_id: "a".into(),
                reason: String::new(),
            },
            g,
        )
        .await;
        let list = |settled: bool| ListQueuedInputs {
            task_id: Some(task.clone()),
            include_settled: settled,
        };
        let l: QueuedInputList = cmd(&mut c, "ListQueuedInputs", list(false), None).await;
        let after_changes = items_of(&l);
        let acc: InterruptAccepted = cmd(
            &mut c,
            "SendQueuedInputNow",
            SendQueuedInputNow {
                task_id: Some(task.clone()),
                input_id: "c".into(),
                interrupt_id: String::new(),
                reason: String::new(),
            },
            g,
        )
        .await;
        assert!(acc.run_alive, "{acc:?}");
        wait_for_command(&needle, false);
        let deadline = Instant::now() + Duration::from_secs(90);
        loop {
            let st: TaskStatus = cmd(
                &mut c,
                "GetTaskStatus",
                GetTaskStatus {
                    task_id: Some(task.clone()),
                },
                None,
            )
            .await;
            if !st.loop_alive {
                break;
            }
            assert!(
                Instant::now() < deadline,
                "the desktop's run never stopped: {st:?}"
            );
            tokio::time::sleep(Duration::from_millis(200)).await;
        }
        let l: QueuedInputList = cmd(&mut c, "ListQueuedInputs", list(true), None).await;
        (
            hex(&session),
            hex(&task),
            after_changes,
            acc.kind,
            items_of(&l),
        )
    });
    let all = seen.lock().unwrap().clone();
    let desktop = Outcome {
        after_changes,
        send_now_kind,
        after_stop,
        events: queue_events(&cli, &dsid, &dtid),
        inputs: inputs_of(&all[cli_bodies.len()..]),
    };

    // ---- the same results ----
    eprintln!("compared outcome (both surfaces):\n{headless:#?}");
    assert_eq!(
        headless, desktop,
        "the queue commands give the same results from either surface\nheadless: {headless:#?}\ndesktop: {desktop:#?}"
    );
    // And they are the results QUAL-PX-050 names: the edit, the move and the
    // removal took effect before dispatch; Send now started the next turn from
    // the sent input; the edited input drained as its own turn; the removed
    // one was never dispatched.
    assert_eq!(
        headless
            .after_changes
            .iter()
            .map(|i| (i.id.as_str(), i.text.as_str(), i.edited))
            .collect::<Vec<_>>(),
        [("c", "third", false), ("b", "second, edited", true)],
        "{headless:#?}"
    );
    assert_eq!(headless.send_now_kind, "SEND_NOW");
    assert_eq!(headless.inputs[0], Vec::<String>::new(), "{headless:#?}");
    assert_eq!(headless.inputs[1], ["[SEND_NOW] third"], "{headless:#?}");
    assert!(
        headless
            .inputs
            .iter()
            .any(|i| i.contains(&"[FOLLOW_UP] second, edited".to_owned())),
        "{headless:#?}"
    );
    assert!(
        !headless
            .inputs
            .iter()
            .flatten()
            .any(|i| i.contains("first")),
        "the removed input never reached the model: {headless:#?}"
    );
    assert!(
        headless.after_stop.iter().all(|i| i.state != "QUEUED"),
        "{headless:#?}"
    );
    let applied: Vec<&String> = headless
        .events
        .iter()
        .filter(|e| e.starts_with("TaskInterruptApplied"))
        .collect();
    assert_eq!(applied.len(), 1, "{headless:#?}");
    assert!(
        applied[0].contains(r#""outcome":"TOOL_CANCELLED""#)
            && applied[0].contains(r#""next":"DISPATCH""#),
        "{applied:?}"
    );
}
