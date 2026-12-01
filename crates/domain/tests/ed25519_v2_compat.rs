//! Signatures and keys made under ed25519-dalek 2.x still hold under 3.x.
//!
//! The workspace moved from ed25519-dalek 2.2.0 (curve25519-dalek 4.1.3,
//! RUSTSEC-2026-0620) to 3.0.0 (curve25519-dalek 5.1). Policy bundles,
//! actuator supply manifests, guest images, registries, skill packages and
//! extension manifests signed before the move must keep verifying after it,
//! and a key must keep its public encoding. Every vector below was produced
//! by ed25519-dalek 2.2.0 through the workspace's own signing code at commit
//! 13d836e0, then frozen here; the RFC 8032 vectors anchor the algorithm to
//! the standard rather than to one library. Ed25519 signing is
//! deterministic, so the 3.x signer must also reproduce each signature
//! byte for byte.

use ed25519_dalek::{Signature, Signer, SigningKey, Verifier, VerifyingKey};
use modbit_domain::policy_bundle::{self, BundleRefusal, Expect, SignedBundle};

/// The 2.x vectors' seed: the bytes 0x00..=0x1f.
fn seed() -> [u8; 32] {
    core::array::from_fn(|i| u8::try_from(i).unwrap())
}

/// The public key ed25519-dalek 2.2.0 derived from [`seed`].
const PUBLIC_V2: &str = "03a107bff3ce10be1d70dd18e74bc09967e4d6309ba50d5f1ddc8664125531b8";

/// 1 KiB of a fixed pattern.
fn long_message() -> Vec<u8> {
    (0..1024u32).map(|i| (i * 7 + 3) as u8).collect()
}

/// `(message, signature by 2.2.0 under [`seed`])`.
fn raw_vectors() -> Vec<(Vec<u8>, &'static str)> {
    vec![
        (
            Vec::new(),
            "9ca53579530654d5c3df77089ef45eda613e2fedf670e96bedac4639504e5845\
             ef4b95d5793077233dd16817b2532e9c5525872a73a4ad74b759369a9e05c102",
        ),
        (
            b"modbit ed25519-dalek 2.x compatibility vector".to_vec(),
            "d93092fb1c8bf0590dc1b35e468c1fe1372737fd02dc4e4602223c4735d8c994\
             8178ec5f221146c22e47d98b106fab36c25ee2af5d12e148fcfc01d356fb8d03",
        ),
        (
            long_message(),
            "fc25cfb46fb28354f38848a22d892651dbf65113a11b71c2912a10fa5a57e79f\
             cb0233e1d72bb279d69b347f155db3073c48b8dc4ddfdb9d6f758444f15e3c01",
        ),
    ]
}

/// RFC 8032 section 7.1, TEST 1-3: `(secret, public, message, signature)`.
const RFC8032: [(&str, &str, &str, &str); 3] = [
    (
        "9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60",
        "d75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a",
        "",
        "e5564300c360ac729086e2cc806e828a84877f1eb8e5d974d873e065224901555fb8821590a33bacc61e39701cf9b46bd25bf5f0595bbe24655141438e7a100b",
    ),
    (
        "4ccd089b28ff96da9db6c346ec114e0f5b8a319f35aba624da8cf6ed4fb8a6fb",
        "3d4017c3e843895a92b70aa74d1b7ebc9c982ccf2ec4968cc0cd55f12af4660c",
        "72",
        "92a009a9f0d4cab8720e820b5f642540a2b27b5416503f8fb3762223ebdb69da085ac1e43e15996e458f3613d0f11d8c387b2eaeb4302aeeb00d291612bb0c00",
    ),
    (
        "c5aa8df43f9f837bedb7442f31dcb7b166d38535076f094b85ce3a2e0b4458f7",
        "fc51cd8e6218a1a38da47ed00230f0580816ed13ba3303ac5deb911548908025",
        "af82",
        "6291d657deec24024827e69c3abe01a30ce548a284743a445e3680d7db5ac3ac18ff9b538d16f290ae67f760984dc6594a7c15e9716ed28dc027beceea1ec40a",
    ),
];

fn arr<const N: usize>(h: &str) -> [u8; N] {
    hex::decode(h).unwrap().try_into().unwrap()
}

/// Verify under every entry point the workspace uses: the `Verifier` trait
/// (policy bundles, supply manifests, guest images, extensions, the CLI) and
/// `verify_strict` (registries, skill packages, OIDC tokens).
fn verifies_everywhere(public: &[u8; 32], message: &[u8], signature: &[u8; 64]) {
    let vk = VerifyingKey::from_bytes(public).expect("a 2.x public key decodes");
    let sig = Signature::from_bytes(signature);
    assert_eq!(Signature::from_slice(signature).unwrap(), sig);
    vk.verify(message, &sig).expect("Verifier::verify");
    vk.verify_strict(message, &sig).expect("verify_strict");
    // and the check is real: one flipped bit in the message or the
    // signature is refused
    let mut bent = message.to_vec();
    bent.push(0);
    assert!(vk.verify(&bent, &sig).is_err());
    let mut bad = *signature;
    bad[0] ^= 1;
    assert!(vk.verify(message, &Signature::from_bytes(&bad)).is_err());
    assert!(
        vk.verify_strict(message, &Signature::from_bytes(&bad))
            .is_err()
    );
}

#[test]
fn a_key_derived_under_2x_has_the_same_public_encoding_under_3x() {
    let key = SigningKey::from_bytes(&seed());
    assert_eq!(hex::encode(key.verifying_key().to_bytes()), PUBLIC_V2);
    assert_eq!(key.to_bytes(), seed(), "the 32-byte seed round-trips");
    let vk = VerifyingKey::from_bytes(&arr(PUBLIC_V2)).unwrap();
    assert_eq!(vk, key.verifying_key());
    assert_eq!(vk.to_bytes(), arr::<32>(PUBLIC_V2));
}

#[test]
fn signatures_made_by_2x_verify_under_3x_and_3x_reproduces_them_byte_for_byte() {
    let key = SigningKey::from_bytes(&seed());
    for (message, sig_v2) in raw_vectors() {
        let sig_v2: [u8; 64] = arr(sig_v2);
        verifies_everywhere(&arr(PUBLIC_V2), &message, &sig_v2);
        assert_eq!(
            key.sign(&message).to_bytes(),
            sig_v2,
            "3.x signs a {}-byte message to the same bytes as 2.x",
            message.len()
        );
    }
}

#[test]
fn the_rfc_8032_vectors_hold() {
    for (secret, public, message, signature) in RFC8032 {
        let key = SigningKey::from_bytes(&arr(secret));
        assert_eq!(key.verifying_key().to_bytes(), arr::<32>(public));
        let message = hex::decode(message).unwrap();
        assert_eq!(key.sign(&message).to_bytes(), arr::<64>(signature));
        verifies_everywhere(&arr(public), &message, &arr(signature));
    }
}

/// A policy bundle `policy_bundle::sign` produced under 2.2.0.
fn bundle_v2() -> SignedBundle {
    SignedBundle {
        key_id: "org-compat".into(),
        document: r#"{"kind":"modbit-policy-bundle","schema_version":1,"tenant_id":"t-compat","generation":7,"issued_at_ms":1764547200000,"expires_at_ms":4102444800000,"min_protocol_major":1,"admin_config":{"network_allow":["api.example.com"],"permissions":{"task.handoff":"DENY"}}}"#.into(),
        signature: "0927ec54b6db7ca4564d9179e242bda11e2ab12a3a91920f5982018886b025b7\
                    64e09f1f3ffcc10a1e0387202c528d047e39104e1f103c3a34255d8548eade01"
            .into(),
    }
}

#[test]
fn a_policy_bundle_signed_under_2x_is_accepted_by_the_3x_verifier() {
    let keys = vec![("org-compat".to_owned(), arr::<32>(PUBLIC_V2))];
    let expect = |now_ms| Expect {
        keys: &keys,
        tenant_id: "t-compat",
        now_ms,
        min_generation: 7,
        protocol_major: 1,
    };
    let signed = bundle_v2();
    let doc = policy_bundle::verify(&signed, &expect(1_764_547_200_000)).unwrap();
    assert_eq!(doc.generation, 7);
    assert_eq!(doc.tenant_id, "t-compat");

    // re-signing the same document under 3.x gives the same envelope
    let key = SigningKey::from_bytes(&seed());
    assert_eq!(
        policy_bundle::sign(&doc, "org-compat", &key).unwrap(),
        signed
    );

    // and the old signature still binds the old text
    let mut tampered = signed;
    tampered.document = tampered.document.replace("DENY", "ALLOW");
    assert_eq!(
        policy_bundle::verify(&tampered, &expect(1_764_547_200_000)),
        Err(BundleRefusal::BadSignature)
    );
}
