//! An actuator supply manifest signed under ed25519-dalek 2.x verifies under
//! 3.x (the RUSTSEC-2026-0620 upgrade).
//!
//! The release pipeline signs the helper manifest and every Core pins the
//! key; a helper bundle published before the upgrade has to keep launching
//! (and keep its rollback target) after it. The envelope and pinned key below
//! were produced by `supply::sign_manifest` and `supply::pinned_for` under
//! ed25519-dalek 2.2.0 at commit 13d836e0, then frozen.

use ed25519_dalek::SigningKey;
use modbit_computer::supply::{
    PinnedKey, SignedManifest, SupplyError, pinned_for, sign_manifest, verify_manifest,
};

fn seed() -> [u8; 32] {
    core::array::from_fn(|i| u8::try_from(i).unwrap())
}

fn pinned_v2() -> PinnedKey {
    PinnedKey {
        key_id: "a050837d85070582".into(),
        public_key_pem: "-----BEGIN PUBLIC KEY-----\n\
                         MCowBQYDK2VwAyEAA6EHv/POEL4dcN0Y50vAmWfk1jCbpQ1fHdyGZBJVMbg=\n\
                         -----END PUBLIC KEY-----\n"
            .into(),
        revoked: false,
    }
}

fn signed_v2() -> SignedManifest {
    SignedManifest {
        payload: r#"{"schema":1,"kind":"modbit-actuator-manifest","helpers":[{"id":"modbit-actuator-macos","version":"1.4.2","path":"modbit-actuator-macos","sha256":"9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08","size":4,"platform":"macos","arch":"universal","min_core_version":"0.1.0","protocol_major":1,"require_signature":true,"designated_requirement":"identifier \"dev.modbit.actuator\"","rollback_to":"1.4.1"}],"sbom":[{"name":"actuator.cdx.json","sha256":"e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"}]}"#.into(),
        signature: "fMF4ztkb1r93i/D2XTVrWCYVi5oBg//7Wa1EIcjc5SVUIKJ1tvTLQb1x+Z39ncrDtYKfp+maT+6bs2zLI4n/Aw==".into(),
        key_id: "a050837d85070582".into(),
    }
}

#[test]
fn a_supply_manifest_signed_under_2x_verifies_under_3x() {
    let m = verify_manifest(&signed_v2(), &[pinned_v2()]).expect("the 2.x envelope verifies");
    assert_eq!(m.helpers[0].version, "1.4.2");
    assert_eq!(m.helpers[0].rollback_to.as_deref(), Some("1.4.1"));

    // the same key pins to the same id and PEM, and signs to the same bytes
    let sk = SigningKey::from_bytes(&seed());
    assert_eq!(pinned_for(&sk), pinned_v2());
    assert_eq!(sign_manifest(&m, &sk), signed_v2());

    // the old signature still binds the old payload
    let mut t = signed_v2();
    t.payload = t.payload.replace("1.4.2", "9.9.9");
    assert_eq!(
        verify_manifest(&t, &[pinned_v2()]),
        Err(SupplyError::SignatureInvalid)
    );
}
