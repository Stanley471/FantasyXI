use fantasyxi_passkey_wallet::{
    PasskeySignature, PasskeyWallet, PasskeyWalletClient, PasskeyWalletError,
};
use p256::ecdsa::{signature::hazmat::PrehashSigner, Signature, SigningKey};
use sha2::{Digest, Sha256};
use soroban_sdk::auth::{Context, ContractContext};
use soroban_sdk::testutils::Address as _;
use soroban_sdk::{
    contract, contractimpl, vec, Address, Bytes, BytesN, Env, IntoVal, Symbol, TryFromVal, Vec,
};

const ORIGIN: &str = "https://fantasyxi.app";
const RP_ID: &str = "fantasyxi.app";
const CREDENTIAL_ID: &[u8] = b"fantasyxi-passkey-credential-1";

#[contract]
pub struct EchoContract;

#[contractimpl]
impl EchoContract {
    pub fn echo(_env: Env, value: u32) -> u32 {
        value + 1
    }
}

fn b64url(bytes: &[u8]) -> String {
    const ALPHABET: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
    let mut output = String::new();
    let mut index = 0usize;
    while index + 3 <= bytes.len() {
        let value = ((bytes[index] as u32) << 16)
            | ((bytes[index + 1] as u32) << 8)
            | bytes[index + 2] as u32;
        output.push(ALPHABET[((value >> 18) & 0x3f) as usize] as char);
        output.push(ALPHABET[((value >> 12) & 0x3f) as usize] as char);
        output.push(ALPHABET[((value >> 6) & 0x3f) as usize] as char);
        output.push(ALPHABET[(value & 0x3f) as usize] as char);
        index += 3;
    }
    let remainder = &bytes[index..];
    if remainder.len() == 2 {
        let value = ((remainder[0] as u32) << 16) | ((remainder[1] as u32) << 8);
        output.push(ALPHABET[((value >> 18) & 0x3f) as usize] as char);
        output.push(ALPHABET[((value >> 12) & 0x3f) as usize] as char);
        output.push(ALPHABET[((value >> 6) & 0x3f) as usize] as char);
    } else if remainder.len() == 1 {
        let value = (remainder[0] as u32) << 16;
        output.push(ALPHABET[((value >> 18) & 0x3f) as usize] as char);
        output.push(ALPHABET[((value >> 12) & 0x3f) as usize] as char);
    }
    output
}

fn rp_id_hash(env: &Env) -> BytesN<32> {
    let digest = Sha256::digest(RP_ID.as_bytes());
    let mut bytes = [0u8; 32];
    bytes.copy_from_slice(&digest);
    BytesN::from_array(env, &bytes)
}

fn public_key_bytes(signing_key: &SigningKey) -> [u8; 65] {
    let encoded = signing_key.verifying_key().to_encoded_point(false);
    let mut bytes = [0u8; 65];
    bytes.copy_from_slice(encoded.as_bytes());
    bytes
}

#[allow(clippy::too_many_arguments)]
fn build_assertion(
    env: &Env,
    signing_key: &SigningKey,
    credential_id: &[u8],
    origin: &str,
    rp_hash: &BytesN<32>,
    payload: &[u8; 32],
    counter: u32,
    flags: u8,
) -> PasskeySignature {
    let client_data_json = format!(
        "{{\"type\":\"webauthn.get\",\"challenge\":\"{}\",\"origin\":\"{}\",\"crossOrigin\":false}}",
        b64url(payload),
        origin
    );

    let mut authenticator_data: std::vec::Vec<u8> = std::vec::Vec::new();
    authenticator_data.extend_from_slice(&rp_hash.to_array());
    authenticator_data.push(flags);
    authenticator_data.extend_from_slice(&counter.to_be_bytes());

    let mut signed_payload = authenticator_data.clone();
    signed_payload.extend_from_slice(&Sha256::digest(client_data_json.as_bytes()));
    let digest = Sha256::digest(&signed_payload);

    let signature = {
        let raw: Signature = signing_key.sign_prehash(&digest).unwrap();
        raw.normalize_s().unwrap_or(raw)
    };
    let mut signature_bytes = [0u8; 64];
    signature_bytes.copy_from_slice(&signature.to_bytes());

    PasskeySignature {
        credential_id: Bytes::from_slice(env, credential_id),
        authenticator_data: Bytes::from_slice(env, &authenticator_data),
        client_data_json: Bytes::from_slice(env, client_data_json.as_bytes()),
        signature: BytesN::from_array(env, &signature_bytes),
    }
}

fn contract_context(env: &Env) -> Vec<Context> {
    vec![
        env,
        Context::Contract(ContractContext {
            contract: Address::generate(env),
            fn_name: Symbol::new(env, "transfer"),
            args: vec![env],
        }),
    ]
}

fn initialize_wallet<'a>(
    env: &'a Env,
    signing_key: &SigningKey,
) -> (PasskeyWalletClient<'a>, Address) {
    let sponsor = Address::generate(env);
    let wallet_id = env.register(PasskeyWallet, ());
    let client = PasskeyWalletClient::new(env, &wallet_id);
    client.initialize(
        &sponsor,
        &Bytes::from_slice(env, ORIGIN.as_bytes()),
        &rp_id_hash(env),
        &Bytes::from_slice(env, CREDENTIAL_ID),
        &BytesN::from_array(env, &public_key_bytes(signing_key)),
    );
    (client, wallet_id)
}

fn check_auth(
    env: &Env,
    wallet_id: &Address,
    payload: &[u8; 32],
    assertion: PasskeySignature,
) -> Result<(), Result<PasskeyWalletError, soroban_sdk::InvokeError>> {
    env.try_invoke_contract_check_auth::<PasskeyWalletError>(
        wallet_id,
        &BytesN::from_array(env, payload),
        assertion.into_val(env),
        &contract_context(env),
    )
}

#[test]
fn verifies_webauthn_assertion_and_rejects_replay() {
    let env = Env::default();
    env.mock_all_auths();
    let signing_key = SigningKey::from_slice(&[7u8; 32]).unwrap();
    let (client, wallet_id) = initialize_wallet(&env, &signing_key);

    assert_eq!(client.origin(), Bytes::from_slice(&env, ORIGIN.as_bytes()));
    assert_eq!(client.rp_id_hash(), rp_id_hash(&env));
    assert_eq!(client.credential_count(), 1);
    assert_eq!(
        client.get_credential(&Bytes::from_slice(&env, CREDENTIAL_ID)),
        fantasyxi_passkey_wallet::PasskeyCredential {
            credential_id_hash: env
                .crypto()
                .sha256(&Bytes::from_slice(&env, CREDENTIAL_ID))
                .to_bytes(),
            public_key: BytesN::from_array(&env, &public_key_bytes(&signing_key)),
            counter: 0,
            created_at: 0,
            last_used_ledger: env.ledger().sequence(),
        }
    );

    let payload = [0x11u8; 32];
    let assertion = build_assertion(
        &env,
        &signing_key,
        CREDENTIAL_ID,
        ORIGIN,
        &rp_id_hash(&env),
        &payload,
        1,
        0x05,
    );
    assert_eq!(
        check_auth(&env, &wallet_id, &payload, assertion.clone()),
        Ok(())
    );
    assert_eq!(
        client
            .get_credential(&Bytes::from_slice(&env, CREDENTIAL_ID))
            .counter,
        1
    );

    assert_eq!(
        check_auth(&env, &wallet_id, &payload, assertion),
        Err(Ok(PasskeyWalletError::CounterRegression))
    );

    let next_assertion = build_assertion(
        &env,
        &signing_key,
        CREDENTIAL_ID,
        ORIGIN,
        &rp_id_hash(&env),
        &payload,
        2,
        0x05,
    );
    assert_eq!(
        check_auth(&env, &wallet_id, &payload, next_assertion),
        Ok(())
    );
    assert_eq!(
        client
            .get_credential(&Bytes::from_slice(&env, CREDENTIAL_ID))
            .counter,
        2
    );
}

#[test]
fn accepts_zero_counter_for_synced_passkeys() {
    let env = Env::default();
    env.mock_all_auths();
    let signing_key = SigningKey::from_slice(&[9u8; 32]).unwrap();
    let (_client, wallet_id) = initialize_wallet(&env, &signing_key);
    let payload = [0x22u8; 32];

    for _ in 0..2 {
        let assertion = build_assertion(
            &env,
            &signing_key,
            CREDENTIAL_ID,
            ORIGIN,
            &rp_id_hash(&env),
            &payload,
            0,
            0x05,
        );
        assert_eq!(check_auth(&env, &wallet_id, &payload, assertion), Ok(()));
    }
}

#[test]
fn rejects_invalid_challenge_origin_flags_and_credentials() {
    let env = Env::default();
    env.mock_all_auths();
    let signing_key = SigningKey::from_slice(&[11u8; 32]).unwrap();
    let (_client, wallet_id) = initialize_wallet(&env, &signing_key);
    let payload = [0x33u8; 32];

    let wrong_challenge = build_assertion(
        &env,
        &signing_key,
        CREDENTIAL_ID,
        ORIGIN,
        &rp_id_hash(&env),
        &[0x44u8; 32],
        1,
        0x05,
    );
    assert_eq!(
        check_auth(&env, &wallet_id, &payload, wrong_challenge),
        Err(Ok(PasskeyWalletError::InvalidSignaturePayload))
    );

    let wrong_origin = build_assertion(
        &env,
        &signing_key,
        CREDENTIAL_ID,
        "https://evil.example",
        &rp_id_hash(&env),
        &payload,
        1,
        0x05,
    );
    assert_eq!(
        check_auth(&env, &wallet_id, &payload, wrong_origin),
        Err(Ok(PasskeyWalletError::InvalidOrigin))
    );

    let missing_uv = build_assertion(
        &env,
        &signing_key,
        CREDENTIAL_ID,
        ORIGIN,
        &rp_id_hash(&env),
        &payload,
        1,
        0x01,
    );
    assert_eq!(
        check_auth(&env, &wallet_id, &payload, missing_uv),
        Err(Ok(PasskeyWalletError::UserNotVerified))
    );

    let missing_up = build_assertion(
        &env,
        &signing_key,
        CREDENTIAL_ID,
        ORIGIN,
        &rp_id_hash(&env),
        &payload,
        1,
        0x04,
    );
    assert_eq!(
        check_auth(&env, &wallet_id, &payload, missing_up),
        Err(Ok(PasskeyWalletError::UserNotPresent))
    );

    let attested_flag = build_assertion(
        &env,
        &signing_key,
        CREDENTIAL_ID,
        ORIGIN,
        &rp_id_hash(&env),
        &payload,
        1,
        0x45,
    );
    assert_eq!(
        check_auth(&env, &wallet_id, &payload, attested_flag),
        Err(Ok(PasskeyWalletError::InvalidAuthenticatorData))
    );

    let unknown_credential = build_assertion(
        &env,
        &signing_key,
        b"unknown-credential",
        ORIGIN,
        &rp_id_hash(&env),
        &payload,
        1,
        0x05,
    );
    assert_eq!(
        check_auth(&env, &wallet_id, &payload, unknown_credential),
        Err(Ok(PasskeyWalletError::CredentialNotFound))
    );

    let mut malformed = build_assertion(
        &env,
        &signing_key,
        CREDENTIAL_ID,
        ORIGIN,
        &rp_id_hash(&env),
        &payload,
        1,
        0x05,
    );
    malformed.client_data_json = Bytes::from_slice(&env, b"not-json");
    assert_eq!(
        check_auth(&env, &wallet_id, &payload, malformed),
        Err(Ok(PasskeyWalletError::InvalidClientData))
    );

    let mut zero_signature = build_assertion(
        &env,
        &signing_key,
        CREDENTIAL_ID,
        ORIGIN,
        &rp_id_hash(&env),
        &payload,
        1,
        0x05,
    );
    zero_signature.signature = BytesN::from_array(&env, &[0u8; 64]);
    assert_eq!(
        check_auth(&env, &wallet_id, &payload, zero_signature),
        Err(Ok(PasskeyWalletError::InvalidSignature))
    );
}

#[test]
fn manages_credentials_and_wallet_configuration() {
    let env = Env::default();
    env.mock_all_auths();
    let signing_key = SigningKey::from_slice(&[13u8; 32]).unwrap();
    let other_key = SigningKey::from_slice(&[17u8; 32]).unwrap();
    let (client, _wallet_id) = initialize_wallet(&env, &signing_key);

    let second_id = Bytes::from_slice(&env, b"fantasyxi-passkey-credential-2");
    let second_key = BytesN::from_array(&env, &public_key_bytes(&other_key));
    client.add_credential(&second_id, &second_key);
    assert_eq!(client.credential_count(), 2);
    assert_eq!(
        client.try_add_credential(&second_id, &second_key),
        Err(Ok(PasskeyWalletError::CredentialAlreadyExists))
    );

    let third_id = Bytes::from_slice(&env, b"fantasyxi-passkey-credential-3");
    client.rotate_credential(&second_id, &third_id, &second_key);
    assert_eq!(client.credential_count(), 2);
    assert_eq!(
        client.try_get_credential(&second_id),
        Err(Ok(PasskeyWalletError::CredentialNotFound))
    );
    assert_eq!(client.get_credential(&third_id).public_key, second_key);

    client.remove_credential(&third_id);
    assert_eq!(client.credential_count(), 1);
    assert_eq!(
        client.try_remove_credential(&Bytes::from_slice(&env, CREDENTIAL_ID)),
        Err(Ok(PasskeyWalletError::LastCredential))
    );

    let new_origin = Bytes::from_slice(&env, b"https://app.fantasyxi.example");
    client.set_origin(&new_origin);
    assert_eq!(client.origin(), new_origin);

    let new_rp_hash = BytesN::from_array(&env, &[0x5a; 32]);
    client.set_rp_id_hash(&new_rp_hash);
    assert_eq!(client.rp_id_hash(), new_rp_hash);
    assert_eq!(
        client.try_set_rp_id_hash(&BytesN::from_array(&env, &[0; 32])),
        Err(Ok(PasskeyWalletError::InvalidRpIdHash))
    );
}

#[test]
fn executes_contract_calls_as_the_wallet() {
    let env = Env::default();
    env.mock_all_auths();
    let signing_key = SigningKey::from_slice(&[19u8; 32]).unwrap();
    let (client, _wallet_id) = initialize_wallet(&env, &signing_key);
    let target = env.register(EchoContract, ());
    let args = vec![&env, 41u32.into_val(&env)];

    let result = client.execute(&target, &Symbol::new(&env, "echo"), &args);
    assert_eq!(u32::try_from_val(&env, &result).unwrap(), 42);
}
