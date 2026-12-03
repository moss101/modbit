//! PX-114: the paired projection trial harness run end to end against the
//! real Core through `modbit-cli`, with a SCRIPTED provider. This checks the
//! harness (arms, measurements from the event log and the economics view,
//! the report, the rule). It is not a live result and the report says so;
//! the live paired trial needs a provider the owner configures.

mod px_common;

use modbit_bench_context_economics::projection_trial::{
    Arm, Direction, RunConfig, report, run_matrix, run_matrix_capped, validate,
};
use modbit_bench_context_economics::spend::{Price, SpendMeter};
use modbit_bench_context_economics::suite::{TrialTask, builtin_suite};
use px_common::*;
use serde_json::json;
use std::sync::Arc;

fn solve_script(task: &TrialTask, arm: Arm, sabotage: bool) -> Vec<serde_json::Value> {
    let paths: Vec<&str> = task.reference.iter().map(|(p, _)| p.as_str()).collect();
    let content = |c: &str| {
        if sabotage {
            format!("{c}\nraise SystemExit('sabotaged')\n")
        } else {
            c.to_owned()
        }
    };
    let mut steps = vec![
        json!({"calls": [{"name": "plan.update", "args": {"outcome": task.id, "expected_files": paths}}]}),
    ];
    match arm {
        Arm::Direct => {
            for (p, c) in &task.reference {
                steps.push(json!({"calls": [{"name": "fs.read", "args": {"path": p}}]}));
                steps.push(json!({"calls": [{"name": "change.apply", "args": {"path": p, "op": "replace", "content": content(c)}}]}));
            }
        }
        Arm::Procedural | Arm::ExecOnly => {
            let mut program = String::new();
            for (p, c) in &task.reference {
                program.push_str(&format!(
                    "await tools.fs.read({{ path: {} }});\nawait tools.change.apply({{ path: {}, op: 'replace', content: {} }});\n",
                    serde_json::to_string(p).unwrap(),
                    serde_json::to_string(p).unwrap(),
                    serde_json::to_string(&content(c)).unwrap()
                ));
            }
            program.push_str("return 'done';\n");
            steps.push(json!({"calls": [{"name": "proc.exec", "args": {"program": program}}]}));
        }
    }
    steps.push(json!({"calls": [{"name": "task.complete", "args": {"summary": "done", "self_review": {"findings": []}}}]}));
    steps
}

fn arm_of(body: &serde_json::Value) -> Arm {
    let names = request_tool_names(body);
    if !names.iter().any(|n| n == "proc.exec") {
        Arm::Direct
    } else if names.len() <= 8 {
        Arm::ExecOnly
    } else {
        Arm::Procedural
    }
}

fn task_of<'a>(body: &serde_json::Value, tasks: &'a [TrialTask]) -> &'a TrialTask {
    let text = body["messages"].to_string();
    tasks
        .iter()
        .find(|t| text.contains(&serde_json::to_string(&t.goal).unwrap()[1..t.goal.len().min(60)]))
        .expect("the request names a suite task")
}

#[tokio::test(flavor = "multi_thread")]
async fn the_trial_harness_runs_three_arms_through_the_real_core_and_reports_every_run() {
    trial_harness(&[]).await;
}

/// The same harness when every program outlives `proc.exec`'s inline grace
/// (which a slow runner does by accident and `MODBIT_EXEC_INLINE_GRACE_MS=1`
/// makes a certainty): each procedural and exec-only run is handed a handle,
/// the scripted model waits for it, and every run still ends where it would
/// have - the wait is not a step of the script.
#[tokio::test(flavor = "multi_thread")]
async fn the_trial_harness_is_unchanged_when_every_program_outlives_the_inline_grace() {
    trial_harness(&[("MODBIT_EXEC_INLINE_GRACE_MS", "1")]).await;
}

async fn trial_harness(extra_env: &[(&str, &str)]) {
    let tasks: Vec<TrialTask> = builtin_suite().into_iter().take(2).collect();
    let suite = Arc::new(tasks.clone());
    // The second task is sabotaged under exec_only only: a failed arm must
    // appear in the report, counted and named.
    let reply_suite = Arc::clone(&suite);
    let (base, seen) = scripted_model_fn(Arc::new(move |body, _results| {
        let arm = arm_of(body);
        let task = task_of(body, &reply_suite);
        let sabotage = arm == Arm::ExecOnly && task.id == reply_suite[1].id;
        // A program that outlives proc.exec's 2 s inline grace (a slow
        // runner's) is waited for, and the wait is not a step of the script.
        if let Some(wait) = program_wait_reply(body) {
            return wait;
        }
        solve_script(task, arm, sabotage)
            .get(script_steps_done(body))
            .cloned()
            .unwrap_or_else(|| json!({"text": "nothing further"}))
    }))
    .await;
    let core_bin = std::path::PathBuf::from(env!("CARGO_BIN_EXE_modbit-core"));
    let cli_name = if cfg!(windows) {
        "modbit-cli.exe"
    } else {
        "modbit-cli"
    };
    let cli = core_bin.with_file_name(cli_name);
    assert!(cli.exists(), "build modbit-cli first: {}", cli.display());
    let cfg = RunConfig {
        cli,
        core: core_bin,
        model: "gpt-5-mini".into(),
        env: {
            let mut env = model_env(&base);
            env.extend(extra_env.iter().map(|(k, v)| ((*k).into(), (*v).into())));
            env
        },
        max_turns: 10,
        live: false,
    };
    let runs = tokio::task::spawn_blocking({
        let cfg = cfg.clone();
        let tasks = tasks.clone();
        move || run_matrix(&cfg, &tasks, 2)
    })
    .await
    .unwrap();
    assert_eq!(runs.len(), 12, "2 tasks x 2 repeats x 3 arms");
    for r in &runs {
        assert!(r.error.is_none(), "{:?} {:?}", r.arm, r.error);
        assert!(r.trial.model_calls > 0 && r.trial.input_tokens > 0, "{r:?}");
        assert!(!r.schema_bytes_per_request.is_empty(), "{r:?}");
        let sabotaged = r.arm == Arm::ExecOnly && r.trial.task == tasks[1].id;
        assert_eq!(
            r.trial.verified, !sabotaged,
            "{:?} {} -> {}",
            r.arm, r.trial.task, r.state
        );
    }
    // The measured schema bytes follow the surface: the Core's recorded
    // per-request bytes equal what the provider received.
    let bodies = seen.lock().unwrap().clone();
    let recorded: u64 = runs
        .iter()
        .flat_map(|r| r.schema_bytes_per_request.iter())
        .sum();
    let received: u64 = bodies.iter().map(|b| request_schema_bytes(b) as u64).sum();
    assert_eq!(recorded, received, "recorded bytes equal received bytes");
    let per_request = |arm: Arm| -> f64 {
        let v: Vec<u64> = runs
            .iter()
            .filter(|r| r.arm == arm)
            .flat_map(|r| r.schema_bytes_per_request.clone())
            .collect();
        v.iter().sum::<u64>() as f64 / v.len() as f64
    };
    let (d, p, e) = (
        per_request(Arm::Direct),
        per_request(Arm::Procedural),
        per_request(Arm::ExecOnly),
    );
    eprintln!(
        "PX114_TRIAL_SCHEMA_BYTES_PER_REQUEST direct(typed)={d:.0} procedural(default)={p:.0} exec_only={e:.0}"
    );
    assert!(d < p, "typed carries no program runtime: {d} vs {p}");
    assert!(e * 2.0 < p, "exec_only is far smaller: {e} vs {p}");
    // The report: scripted, so nothing is decided, and every arm and every
    // run (the failed ones too) is in it.
    let rep = report(&runs, "gpt-5-mini", 2, 2, false);
    validate(&rep, 2, 2).unwrap();
    let exec = rep.arms.iter().find(|a| a.arm == Arm::ExecOnly).unwrap();
    assert_eq!((exec.runs, exec.accuracy.k), (4, 2));
    assert_eq!(exec.failed_runs.len(), 2, "{:?}", exec.failed_runs);
    assert!(
        rep.comparisons
            .iter()
            .all(|c| c.direction == Direction::NotEvaluated)
    );
    assert!(rep.method.contains("not a live result"));
}

/// The live matrix runs under a hard spend cap (the `live-core` workflow's
/// PX-114 job): a run starts only if the meter admits it, every finished run
/// is charged from the usage the gateway returned, and once the cap refuses,
/// no further run starts and the matrix says it is partial. A scripted
/// provider stands in for the gateway, so this checks the harness only.
#[tokio::test(flavor = "multi_thread")]
async fn the_capped_matrix_stops_when_the_cap_refuses_and_charges_what_the_runs_used() {
    let tasks: Vec<TrialTask> = builtin_suite().into_iter().take(3).collect();
    let suite = Arc::new(tasks.clone());
    let reply_suite = Arc::clone(&suite);
    let (base, _seen) = scripted_model_fn(Arc::new(move |body, _results| {
        let arm = arm_of(body);
        let task = task_of(body, &reply_suite);
        if let Some(wait) = program_wait_reply(body) {
            return wait;
        }
        solve_script(task, arm, false)
            .get(script_steps_done(body))
            .cloned()
            .unwrap_or_else(|| json!({"text": "nothing further"}))
    }))
    .await;
    let core_bin = std::path::PathBuf::from(env!("CARGO_BIN_EXE_modbit-core"));
    let cli = core_bin.with_file_name(if cfg!(windows) {
        "modbit-cli.exe"
    } else {
        "modbit-cli"
    });
    assert!(cli.exists(), "build modbit-cli first: {}", cli.display());
    let cfg = RunConfig {
        cli,
        core: core_bin,
        model: "gpt-5-mini".into(),
        env: model_env(&base),
        max_turns: 10,
        live: false,
    };
    // 10 USD per million tokens: a run of about 8 000 tokens costs about 8
    // cents, so a 0.2 USD cap with 0.1 reserved per run admits only a few of
    // the nine.
    let price = Price {
        input_per_mtok_usd: 10.0,
        output_per_mtok_usd: 10.0,
    };
    let meter = SpendMeter::new(0.2).unwrap();
    let capped = tokio::task::spawn_blocking({
        let cfg = cfg.clone();
        let tasks = tasks.clone();
        move || run_matrix_capped(&cfg, &tasks, 1, 1, &meter, price, 0.1)
    })
    .await
    .unwrap();
    assert_eq!(capped.planned, 9, "3 tasks x 1 repeat x 3 arms");
    assert!(
        !capped.runs.is_empty() && capped.runs.len() < 9,
        "the cap stopped the matrix part way: {} runs",
        capped.runs.len()
    );
    assert!(capped.spend.stopped_by_cap, "{:?}", capped.spend);
    let tokens: u64 = capped
        .runs
        .iter()
        .map(|r| r.trial.input_tokens + r.trial.output_tokens)
        .sum();
    let input: u64 = capped.runs.iter().map(|r| r.trial.input_tokens).sum();
    assert_eq!(
        capped.spend.input_tokens, input,
        "charged from the usage the runs returned"
    );
    assert!(tokens > 0);
    // It never started a run the meter would not admit: what was spent stays
    // within the cap plus the one run that was admitted before the last charge.
    assert!(
        capped.spend.spent_usd <= 0.2 + 0.1 + 1e-9,
        "{:?}",
        capped.spend
    );
    // A partial matrix is not a valid report.
    let rep = report(&capped.runs, "gpt-5-mini", 3, 1, false);
    assert!(
        validate(&rep, 3, 1).is_err(),
        "a partial matrix must not validate"
    );
}

/// A run that does not end cleanly is still measured and charged (live-core
/// 46947924846: 22 runs that stopped waiting on a person or their turn budget
/// were reported with zero tokens and charged nothing, so the report's token
/// figures and the spend cap could not see them). Here the exec-only arm's
/// model only talks, so its run stalls and ends waiting for a person: the
/// harness still reads its model calls and tokens from the Core, counts it as
/// not verified, and the meter charges what it used; no run's usage is
/// unknown.
#[tokio::test(flavor = "multi_thread")]
async fn a_run_that_stops_before_it_ends_is_still_measured_and_charged() {
    let tasks: Vec<TrialTask> = builtin_suite().into_iter().take(1).collect();
    let suite = Arc::new(tasks.clone());
    let reply_suite = Arc::clone(&suite);
    let (base, _seen) = scripted_model_fn(Arc::new(move |body, _results| {
        let arm = arm_of(body);
        let task = task_of(body, &reply_suite);
        if arm == Arm::ExecOnly {
            return json!({"text": "Let me think about how to approach this."});
        }
        if let Some(wait) = program_wait_reply(body) {
            return wait;
        }
        solve_script(task, arm, false)
            .get(script_steps_done(body))
            .cloned()
            .unwrap_or_else(|| json!({"text": "nothing further"}))
    }))
    .await;
    let core_bin = std::path::PathBuf::from(env!("CARGO_BIN_EXE_modbit-core"));
    let cli = core_bin.with_file_name(if cfg!(windows) {
        "modbit-cli.exe"
    } else {
        "modbit-cli"
    });
    assert!(cli.exists(), "build modbit-cli first: {}", cli.display());
    let cfg = RunConfig {
        cli,
        core: core_bin,
        model: "gpt-5-mini".into(),
        env: model_env(&base),
        max_turns: 10,
        live: false,
    };
    let price = Price {
        input_per_mtok_usd: 10.0,
        output_per_mtok_usd: 10.0,
    };
    let meter = SpendMeter::new(5.0).unwrap();
    let capped = tokio::task::spawn_blocking({
        let cfg = cfg.clone();
        let tasks = tasks.clone();
        move || {
            let c = run_matrix_capped(&cfg, &tasks, 1, 1, &meter, price, 0.5);
            (c, meter.remaining_usd())
        }
    })
    .await
    .unwrap();
    let (capped, remaining) = capped;
    assert_eq!(capped.runs.len(), 3, "1 task x 1 repeat x 3 arms");
    let stalled = capped.runs.iter().find(|r| r.arm == Arm::ExecOnly).unwrap();
    assert!(
        stalled.error.is_some(),
        "the talking run did not end cleanly: {stalled:?}"
    );
    assert!(
        stalled.trial.model_calls >= 2 && stalled.trial.input_tokens > 0,
        "its model calls and tokens were read from the Core: {:?}",
        stalled.trial
    );
    assert!(!stalled.trial.verified, "not ended cleanly is not solved");
    assert!(
        !stalled.schema_bytes_per_request.is_empty(),
        "its requests were measured too"
    );
    for r in capped.runs.iter().filter(|r| r.arm != Arm::ExecOnly) {
        assert!(r.error.is_none() && r.trial.verified, "{r:?}");
    }
    // The meter charged every run what it used, the stalled one included.
    let input: u64 = capped.runs.iter().map(|r| r.trial.input_tokens).sum();
    assert_eq!(capped.spend.input_tokens, input, "{:?}", capped.spend);
    assert_eq!(capped.spend.unknown_usage_calls, 0, "{:?}", capped.spend);
    assert_eq!(capped.spend.calls, 3);
    // Nothing is still held once every run has settled.
    assert!(
        (remaining - (5.0 - capped.spend.spent_usd)).abs() < 1e-9,
        "{remaining} {:?}",
        capped.spend
    );
}
