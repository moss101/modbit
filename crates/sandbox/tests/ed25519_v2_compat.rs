//! A guest image manifest signed under ed25519-dalek 2.x verifies under 3.x
//! (the RUSTSEC-2026-0620 upgrade).
//!
//! A gateway boots only an image whose publisher manifest verifies; images
//! published before the upgrade must keep booting after it. The envelope
//! below was produced by `image::sign` under ed25519-dalek 2.2.0 at commit
//! 13d836e0 over the image bytes in [`IMAGE`], then frozen.

use ed25519_dalek::SigningKey;
use modbit_sandbox::SandboxError;
use modbit_sandbox::image::{self, SignedManifest};

const IMAGE: &[u8] = b"modbit reference guest image: ed25519-dalek 2.x compatibility vector\n";

fn seed() -> [u8; 32] {
    core::array::from_fn(|i| u8::try_from(i).unwrap())
}

const PUBLIC_V2: &str = "03a107bff3ce10be1d70dd18e74bc09967e4d6309ba50d5f1ddc8664125531b8";

fn signed_v2() -> SignedManifest {
    SignedManifest {
        key_id: "pub-compat".into(),
        signature_hex: "2cc63c5750f752aee2b4cb2b5b87f28b03a3db65a1c34b70bf5d493f5ed52d6e\
                        dd51160f15664947759f5f2219bd0395e6199f4fec7e9ec1df3ea5dfa1ace80f"
            .into(),
        manifest_json: r#"{"kind":"reference-guest","sha256":"1fcc633c8a20b9c61663058e315abb33da7b6c65ecdc9b4e29dfc468725d6444","size":69,"guest_version":"0.9.0","guest_protocol":"1.0","kernel_sha256":"","built_from":"commit:13d836e0","built_at_ms":1764547200000}"#.into(),
    }
}

#[test]
fn a_guest_image_signed_under_2x_verifies_under_3x() {
    let dir = tempfile::tempdir().unwrap();
    let img = dir.path().join("guest.img");
    std::fs::write(&img, IMAGE).unwrap();
    let public: [u8; 32] = hex::decode(PUBLIC_V2).unwrap().try_into().unwrap();
    let trusted = vec![("pub-compat".to_owned(), public)];

    let v = image::verify(&signed_v2(), &img, &trusted).expect("the 2.x manifest verifies");
    assert_eq!(v.manifest.guest_version, "0.9.0");

    // 3.x signs the same manifest to the same envelope
    let key = SigningKey::from_bytes(&seed());
    assert_eq!(key.verifying_key().to_bytes(), public);
    assert_eq!(image::sign(&v.manifest, "pub-compat", &key), signed_v2());

    // the old signature still binds the old manifest
    let mut edited = signed_v2();
    edited.manifest_json = edited.manifest_json.replace("0.9.0", "0.9.1");
    assert!(matches!(
        image::verify(&edited, &img, &trusted),
        Err(SandboxError::Refused { code, .. }) if code == "IMAGE_UNVERIFIED"
    ));
}
