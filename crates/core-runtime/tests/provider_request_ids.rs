//! DR-PX-2026-12-02-022: a provider failure's typed diagnostic names the
//! failed call's request ids, Modbit's own first and then the provider's, and
//! drops a provider id that is not 1 to 128 printable ASCII characters. The
//! ids are evidence only: they change no class, code, retry flag or feature.

use modbit_core_runtime::diagnostics::provider_request_ref;
use modbit_core_runtime::{FailureSource, classify};

fn provider<'a>(
    request_id: Option<&'a str>,
    provider_request_id: Option<&'a str>,
) -> FailureSource<'a> {
    FailureSource::Provider {
        code: "PROVIDER_ERROR",
        message: "HTTP 500: upstream unavailable",
        request_id,
        provider_request_id,
    }
}

#[test]
fn a_provider_failure_names_modbits_request_id_then_the_providers() {
    let d = classify(&provider(Some("0123abcd:3"), Some("req-abc_9")));
    assert_eq!(
        d.evidence_refs,
        ["request:0123abcd:3", "provider-request:req-abc_9"]
    );
    // Without a provider id (the connection dropped before an answer): Modbit's alone.
    let d = classify(&provider(Some("0123abcd:3"), None));
    assert_eq!(d.evidence_refs, ["request:0123abcd:3"]);
    // No call was made (an empty id): nothing.
    assert!(classify(&provider(Some(""), None)).evidence_refs.is_empty());
    assert!(classify(&provider(None, None)).evidence_refs.is_empty());
}

#[test]
fn a_provider_id_that_is_not_one_to_128_printable_ascii_characters_is_dropped_whole() {
    let long = "a".repeat(129);
    for bad in [
        "",
        "req abc",
        "req\nabc",
        "req\u{1b}[31mred",
        "req\tabc",
        "réq",
        long.as_str(),
    ] {
        assert_eq!(provider_request_ref(bad), None, "{bad:?} must be dropped");
        let d = classify(&provider(Some("t:1"), Some(bad)));
        assert_eq!(
            d.evidence_refs,
            ["request:t:1"],
            "Modbit's id stays when the provider's {bad:?} is dropped"
        );
    }
    let edge = "~".repeat(128);
    assert_eq!(
        provider_request_ref(&edge),
        Some(format!("provider-request:{edge}"))
    );
    assert_eq!(
        provider_request_ref("!"),
        Some("provider-request:!".to_owned())
    );
}

#[test]
fn the_ids_change_no_classification() {
    let without = classify(&provider(None, None));
    let with = classify(&provider(Some("t:1"), Some("req-1")));
    assert_eq!(without.class, with.class);
    assert_eq!(without.code, with.code);
    assert_eq!(without.retryable, with.retryable);
    assert_eq!(without.user_action, with.user_action);
    assert_eq!(without.recovery_path, with.recovery_path);
    assert_eq!(without.features, with.features);
    assert_eq!(without.detail, with.detail);
}
