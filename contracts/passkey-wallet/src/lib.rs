#![no_std]

use core::cmp::Ordering;
use soroban_sdk::auth::{Context, CustomAccountInterface};
use soroban_sdk::crypto::Hash;
use soroban_sdk::{
    contract, contracterror, contractimpl, contracttype, symbol_short, Address, Bytes, BytesN, Env,
    Symbol, Val, Vec,
};

const DAY_IN_LEDGERS: u32 = 17280;
const INSTANCE_BUMP_AMOUNT: u32 = 30 * DAY_IN_LEDGERS;
const INSTANCE_LIFETIME_THRESHOLD: u32 = 14 * DAY_IN_LEDGERS;
const PERSISTENT_BUMP_AMOUNT: u32 = 30 * DAY_IN_LEDGERS;
const PERSISTENT_LIFETIME_THRESHOLD: u32 = 14 * DAY_IN_LEDGERS;

const MAX_CREDENTIALS: u32 = 10;
const MAX_CREDENTIAL_ID_LENGTH: u32 = 1024;
const MAX_ORIGIN_LENGTH: u32 = 256;
const MAX_CLIENT_DATA_LENGTH: u32 = 4096;

const FLAG_USER_PRESENT: u8 = 0x01;
const FLAG_USER_VERIFIED: u8 = 0x04;
const FLAG_ATTESTED_CREDENTIAL_DATA: u8 = 0x40;

const SECP256R1_ORDER: [u8; 32] = [
    0xff, 0xff, 0xff, 0xff, 0x00, 0x00, 0x00, 0x00, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff,
    0xbc, 0xe6, 0xfa, 0xad, 0xa7, 0x17, 0x9e, 0x84, 0xf3, 0xb9, 0xca, 0xc2, 0xfc, 0x63, 0x25, 0x51,
];
const SECP256R1_HALF_ORDER: [u8; 32] = [
    0x7f, 0xff, 0xff, 0xff, 0x80, 0x00, 0x00, 0x00, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff,
    0xde, 0x73, 0x7d, 0x56, 0xd3, 0x8b, 0xcf, 0x42, 0x79, 0xdc, 0xe5, 0x61, 0x7e, 0x31, 0x92, 0xa8,
];

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum PasskeyWalletError {
    AlreadyInitialized = 1,
    NotInitialized = 2,
    NotAuthorized = 3,
    InvalidPublicKey = 4,
    InvalidCredentialId = 5,
    CredentialAlreadyExists = 6,
    CredentialNotFound = 7,
    TooManyCredentials = 8,
    InvalidOrigin = 9,
    InvalidRpIdHash = 10,
    InvalidClientData = 11,
    InvalidAuthenticatorData = 12,
    UserNotPresent = 13,
    UserNotVerified = 14,
    CounterRegression = 15,
    InvalidSignature = 16,
    UnsupportedContext = 17,
    InvalidSignaturePayload = 18,
    LastCredential = 19,
}

/// WebAuthn assertion payload attached to a Soroban authorization entry.
#[contracttype]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PasskeySignature {
    pub credential_id: Bytes,
    pub authenticator_data: Bytes,
    pub client_data_json: Bytes,
    /// Compact low-S ES256 signature (`r || s`), 64 bytes.
    pub signature: BytesN<64>,
}

#[contracttype]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PasskeyCredential {
    pub credential_id_hash: BytesN<32>,
    pub public_key: BytesN<65>,
    pub counter: u32,
    pub created_at: u64,
    pub last_used_ledger: u32,
}

#[contracttype]
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum WalletDataKey {
    Origin,
    RpIdHash,
    Credential(BytesN<32>),
    CredentialIds,
}

#[contract]
pub struct PasskeyWallet;

#[contractimpl]
impl PasskeyWallet {
    fn extend_instance_ttl(env: &Env) {
        env.storage()
            .instance()
            .extend_ttl(INSTANCE_LIFETIME_THRESHOLD, INSTANCE_BUMP_AMOUNT);
    }

    fn extend_persistent_ttl(env: &Env, key: &WalletDataKey) {
        env.storage().persistent().extend_ttl(
            key,
            PERSISTENT_LIFETIME_THRESHOLD,
            PERSISTENT_BUMP_AMOUNT,
        );
    }

    fn ensure_initialized(env: &Env) -> Result<(), PasskeyWalletError> {
        if !env.storage().instance().has(&WalletDataKey::Origin) {
            return Err(PasskeyWalletError::NotInitialized);
        }
        Ok(())
    }

    fn require_wallet_auth(env: &Env) -> Result<(), PasskeyWalletError> {
        Self::ensure_initialized(env)?;
        env.current_contract_address().require_auth();
        Ok(())
    }

    fn load_credential_ids(env: &Env) -> Result<Vec<BytesN<32>>, PasskeyWalletError> {
        env.storage()
            .instance()
            .get(&WalletDataKey::CredentialIds)
            .ok_or(PasskeyWalletError::NotInitialized)
    }

    fn hash_credential_id(
        env: &Env,
        credential_id: &Bytes,
    ) -> Result<BytesN<32>, PasskeyWalletError> {
        if credential_id.is_empty() || credential_id.len() > MAX_CREDENTIAL_ID_LENGTH {
            return Err(PasskeyWalletError::InvalidCredentialId);
        }
        Ok(env.crypto().sha256(credential_id).to_bytes())
    }

    fn validate_public_key(public_key: &BytesN<65>) -> Result<(), PasskeyWalletError> {
        let bytes = public_key.to_array();
        if bytes[0] != 0x04 || bytes[1..].iter().all(|byte| *byte == 0) {
            return Err(PasskeyWalletError::InvalidPublicKey);
        }
        Ok(())
    }

    fn validate_origin(origin: &Bytes) -> Result<(), PasskeyWalletError> {
        if origin.is_empty() || origin.len() > MAX_ORIGIN_LENGTH {
            return Err(PasskeyWalletError::InvalidOrigin);
        }
        Ok(())
    }

    fn validate_rp_id_hash(rp_id_hash: &BytesN<32>) -> Result<(), PasskeyWalletError> {
        if rp_id_hash.to_array().iter().all(|byte| *byte == 0) {
            return Err(PasskeyWalletError::InvalidRpIdHash);
        }
        Ok(())
    }

    fn validate_contexts(auth_contexts: &Vec<Context>) -> Result<(), PasskeyWalletError> {
        if auth_contexts.is_empty() {
            return Err(PasskeyWalletError::UnsupportedContext);
        }
        for context in auth_contexts.iter() {
            if !matches!(context, Context::Contract(_)) {
                return Err(PasskeyWalletError::UnsupportedContext);
            }
        }
        Ok(())
    }

    /// One-time wallet setup with the first passkey credential.
    ///
    /// `sponsor` pays for deployment and authorizes initialization so a
    /// pending wallet deployment cannot be front-run by another party.
    pub fn initialize(
        env: Env,
        sponsor: Address,
        origin: Bytes,
        rp_id_hash: BytesN<32>,
        credential_id: Bytes,
        public_key: BytesN<65>,
    ) -> Result<(), PasskeyWalletError> {
        if env.storage().instance().has(&WalletDataKey::Origin) {
            return Err(PasskeyWalletError::AlreadyInitialized);
        }
        sponsor.require_auth();
        Self::validate_origin(&origin)?;
        Self::validate_rp_id_hash(&rp_id_hash)?;
        Self::validate_public_key(&public_key)?;
        let credential_id_hash = Self::hash_credential_id(&env, &credential_id)?;

        let credential = PasskeyCredential {
            credential_id_hash: credential_id_hash.clone(),
            public_key,
            counter: 0,
            created_at: env.ledger().timestamp(),
            last_used_ledger: env.ledger().sequence(),
        };

        let mut credential_ids = Vec::new(&env);
        credential_ids.push_back(credential_id_hash.clone());

        env.storage()
            .instance()
            .set(&WalletDataKey::Origin, &origin);
        env.storage()
            .instance()
            .set(&WalletDataKey::RpIdHash, &rp_id_hash);
        env.storage()
            .instance()
            .set(&WalletDataKey::CredentialIds, &credential_ids);

        let credential_key = WalletDataKey::Credential(credential_id_hash.clone());
        env.storage().persistent().set(&credential_key, &credential);
        Self::extend_persistent_ttl(&env, &credential_key);
        Self::extend_instance_ttl(&env);

        env.events().publish(
            (symbol_short!("passkey"), symbol_short!("init")),
            credential_id_hash,
        );
        Ok(())
    }

    /// Registers another passkey for this wallet. Requires wallet authorization.
    pub fn add_credential(
        env: Env,
        credential_id: Bytes,
        public_key: BytesN<65>,
    ) -> Result<(), PasskeyWalletError> {
        Self::require_wallet_auth(&env)?;
        Self::validate_public_key(&public_key)?;
        let credential_id_hash = Self::hash_credential_id(&env, &credential_id)?;

        let mut credential_ids = Self::load_credential_ids(&env)?;
        if credential_ids.contains(&credential_id_hash) {
            return Err(PasskeyWalletError::CredentialAlreadyExists);
        }
        if credential_ids.len() >= MAX_CREDENTIALS {
            return Err(PasskeyWalletError::TooManyCredentials);
        }

        let credential = PasskeyCredential {
            credential_id_hash: credential_id_hash.clone(),
            public_key,
            counter: 0,
            created_at: env.ledger().timestamp(),
            last_used_ledger: env.ledger().sequence(),
        };
        let credential_key = WalletDataKey::Credential(credential_id_hash.clone());
        env.storage().persistent().set(&credential_key, &credential);
        Self::extend_persistent_ttl(&env, &credential_key);

        credential_ids.push_back(credential_id_hash.clone());
        env.storage()
            .instance()
            .set(&WalletDataKey::CredentialIds, &credential_ids);
        Self::extend_instance_ttl(&env);

        env.events().publish(
            (symbol_short!("passkey"), symbol_short!("added")),
            credential_id_hash,
        );
        Ok(())
    }

    /// Removes a passkey. The final credential cannot be removed.
    pub fn remove_credential(env: Env, credential_id: Bytes) -> Result<(), PasskeyWalletError> {
        Self::require_wallet_auth(&env)?;
        let credential_id_hash = Self::hash_credential_id(&env, &credential_id)?;
        let mut credential_ids = Self::load_credential_ids(&env)?;
        let index = credential_ids
            .first_index_of(&credential_id_hash)
            .ok_or(PasskeyWalletError::CredentialNotFound)?;
        if credential_ids.len() <= 1 {
            return Err(PasskeyWalletError::LastCredential);
        }

        credential_ids.remove(index);
        env.storage()
            .instance()
            .set(&WalletDataKey::CredentialIds, &credential_ids);
        env.storage()
            .persistent()
            .remove(&WalletDataKey::Credential(credential_id_hash.clone()));
        Self::extend_instance_ttl(&env);

        env.events().publish(
            (symbol_short!("passkey"), symbol_short!("removed")),
            credential_id_hash,
        );
        Ok(())
    }

    /// Atomically replaces one passkey with a fresh credential.
    pub fn rotate_credential(
        env: Env,
        old_credential_id: Bytes,
        new_credential_id: Bytes,
        new_public_key: BytesN<65>,
    ) -> Result<(), PasskeyWalletError> {
        Self::require_wallet_auth(&env)?;
        Self::validate_public_key(&new_public_key)?;
        let old_hash = Self::hash_credential_id(&env, &old_credential_id)?;
        let new_hash = Self::hash_credential_id(&env, &new_credential_id)?;

        let mut credential_ids = Self::load_credential_ids(&env)?;
        let index = credential_ids
            .first_index_of(&old_hash)
            .ok_or(PasskeyWalletError::CredentialNotFound)?;
        if credential_ids.contains(&new_hash) {
            return Err(PasskeyWalletError::CredentialAlreadyExists);
        }

        let new_credential = PasskeyCredential {
            credential_id_hash: new_hash.clone(),
            public_key: new_public_key,
            counter: 0,
            created_at: env.ledger().timestamp(),
            last_used_ledger: env.ledger().sequence(),
        };
        let new_key = WalletDataKey::Credential(new_hash.clone());
        env.storage().persistent().set(&new_key, &new_credential);
        Self::extend_persistent_ttl(&env, &new_key);

        env.storage()
            .persistent()
            .remove(&WalletDataKey::Credential(old_hash));
        credential_ids.set(index, new_hash.clone());
        env.storage()
            .instance()
            .set(&WalletDataKey::CredentialIds, &credential_ids);
        Self::extend_instance_ttl(&env);

        env.events().publish(
            (symbol_short!("passkey"), symbol_short!("rotated")),
            new_hash,
        );
        Ok(())
    }

    /// Updates the WebAuthn origin accepted by the wallet.
    pub fn set_origin(env: Env, origin: Bytes) -> Result<(), PasskeyWalletError> {
        Self::require_wallet_auth(&env)?;
        Self::validate_origin(&origin)?;
        env.storage()
            .instance()
            .set(&WalletDataKey::Origin, &origin);
        Self::extend_instance_ttl(&env);
        env.events()
            .publish((symbol_short!("wallet"), symbol_short!("origin")), origin);
        Ok(())
    }

    /// Updates the SHA-256 hash of the WebAuthn relying-party id.
    pub fn set_rp_id_hash(env: Env, rp_id_hash: BytesN<32>) -> Result<(), PasskeyWalletError> {
        Self::require_wallet_auth(&env)?;
        Self::validate_rp_id_hash(&rp_id_hash)?;
        env.storage()
            .instance()
            .set(&WalletDataKey::RpIdHash, &rp_id_hash);
        Self::extend_instance_ttl(&env);
        env.events()
            .publish((symbol_short!("wallet"), symbol_short!("rpid")), rp_id_hash);
        Ok(())
    }

    /// Executes an arbitrary contract call as this smart wallet.
    pub fn execute(
        env: Env,
        target: Address,
        fn_name: Symbol,
        args: Vec<Val>,
    ) -> Result<Val, PasskeyWalletError> {
        Self::require_wallet_auth(&env)?;
        Ok(env.invoke_contract::<Val>(&target, &fn_name, args))
    }

    pub fn origin(env: Env) -> Result<Bytes, PasskeyWalletError> {
        env.storage()
            .instance()
            .get(&WalletDataKey::Origin)
            .ok_or(PasskeyWalletError::NotInitialized)
    }

    pub fn rp_id_hash(env: Env) -> Result<BytesN<32>, PasskeyWalletError> {
        env.storage()
            .instance()
            .get(&WalletDataKey::RpIdHash)
            .ok_or(PasskeyWalletError::NotInitialized)
    }

    pub fn credential_ids(env: Env) -> Result<Vec<BytesN<32>>, PasskeyWalletError> {
        Self::load_credential_ids(&env)
    }

    pub fn credential_count(env: Env) -> Result<u32, PasskeyWalletError> {
        Ok(Self::load_credential_ids(&env)?.len())
    }

    pub fn get_credential(
        env: Env,
        credential_id: Bytes,
    ) -> Result<PasskeyCredential, PasskeyWalletError> {
        Self::ensure_initialized(&env)?;
        let credential_id_hash = Self::hash_credential_id(&env, &credential_id)?;
        env.storage()
            .persistent()
            .get(&WalletDataKey::Credential(credential_id_hash))
            .ok_or(PasskeyWalletError::CredentialNotFound)
    }
}

#[contractimpl]
impl CustomAccountInterface for PasskeyWallet {
    type Signature = PasskeySignature;
    type Error = PasskeyWalletError;

    fn __check_auth(
        env: Env,
        signature_payload: Hash<32>,
        signature: Self::Signature,
        auth_contexts: Vec<Context>,
    ) -> Result<(), Self::Error> {
        Self::validate_contexts(&auth_contexts)?;
        Self::ensure_initialized(&env)?;

        let origin: Bytes = env
            .storage()
            .instance()
            .get(&WalletDataKey::Origin)
            .ok_or(PasskeyWalletError::NotInitialized)?;
        let rp_id_hash: BytesN<32> = env
            .storage()
            .instance()
            .get(&WalletDataKey::RpIdHash)
            .ok_or(PasskeyWalletError::NotInitialized)?;

        if signature.client_data_json.is_empty()
            || signature.client_data_json.len() > MAX_CLIENT_DATA_LENGTH
        {
            return Err(PasskeyWalletError::InvalidClientData);
        }

        let client_data_type =
            extract_json_string_field(&env, &signature.client_data_json, b"type")
                .ok_or(PasskeyWalletError::InvalidClientData)?;
        if !bytes_equal_slice(&client_data_type, b"webauthn.get") {
            return Err(PasskeyWalletError::InvalidClientData);
        }

        let expected_challenge = base64url_encode_32(&signature_payload.to_array());
        let challenge = extract_json_string_field(&env, &signature.client_data_json, b"challenge")
            .ok_or(PasskeyWalletError::InvalidClientData)?;
        if !bytes_equal_slice(&challenge, &expected_challenge) {
            return Err(PasskeyWalletError::InvalidSignaturePayload);
        }

        let asserted_origin =
            extract_json_string_field(&env, &signature.client_data_json, b"origin")
                .ok_or(PasskeyWalletError::InvalidClientData)?;
        if asserted_origin != origin {
            return Err(PasskeyWalletError::InvalidOrigin);
        }

        let (flags, asserted_counter) =
            parse_authenticator_data(&env, &signature.authenticator_data, &rp_id_hash)?;
        if flags & FLAG_USER_PRESENT == 0 {
            return Err(PasskeyWalletError::UserNotPresent);
        }
        if flags & FLAG_USER_VERIFIED == 0 {
            return Err(PasskeyWalletError::UserNotVerified);
        }
        if flags & FLAG_ATTESTED_CREDENTIAL_DATA != 0 {
            return Err(PasskeyWalletError::InvalidAuthenticatorData);
        }

        let credential_id_hash = Self::hash_credential_id(&env, &signature.credential_id)?;
        let credential_key = WalletDataKey::Credential(credential_id_hash);
        let mut credential: PasskeyCredential = env
            .storage()
            .persistent()
            .get(&credential_key)
            .ok_or(PasskeyWalletError::CredentialNotFound)?;

        if (credential.counter > 0 || asserted_counter > 0)
            && asserted_counter <= credential.counter
        {
            return Err(PasskeyWalletError::CounterRegression);
        }
        if !is_valid_compact_signature(&signature.signature) {
            return Err(PasskeyWalletError::InvalidSignature);
        }

        let mut signed_data = signature.authenticator_data.clone();
        let client_data_hash = env.crypto().sha256(&signature.client_data_json);
        signed_data.append(&Bytes::from(client_data_hash));
        let digest = env.crypto().sha256(&signed_data);

        env.crypto()
            .secp256r1_verify(&credential.public_key, &digest, &signature.signature);

        credential.counter = asserted_counter;
        credential.last_used_ledger = env.ledger().sequence();
        env.storage().persistent().set(&credential_key, &credential);
        Self::extend_persistent_ttl(&env, &credential_key);
        Self::extend_instance_ttl(&env);

        env.events().publish(
            (symbol_short!("passkey"), symbol_short!("used")),
            (credential.credential_id_hash, asserted_counter),
        );
        Ok(())
    }
}

fn parse_authenticator_data(
    env: &Env,
    authenticator_data: &Bytes,
    expected_rp_id_hash: &BytesN<32>,
) -> Result<(u8, u32), PasskeyWalletError> {
    if authenticator_data.len() < 37 {
        return Err(PasskeyWalletError::InvalidAuthenticatorData);
    }
    let mut header = [0u8; 37];
    for (index, slot) in header.iter_mut().enumerate() {
        *slot = authenticator_data
            .get(index as u32)
            .ok_or(PasskeyWalletError::InvalidAuthenticatorData)?;
    }
    let mut rp_id_hash = [0u8; 32];
    rp_id_hash.copy_from_slice(&header[..32]);
    if &BytesN::from_array(env, &rp_id_hash) != expected_rp_id_hash {
        return Err(PasskeyWalletError::InvalidRpIdHash);
    }
    let flags = header[32];
    let counter = u32::from_be_bytes([header[33], header[34], header[35], header[36]]);
    Ok((flags, counter))
}

fn is_valid_compact_signature(signature: &BytesN<64>) -> bool {
    let raw = signature.to_array();
    let (r, s) = raw.split_at(32);
    if r.iter().all(|byte| *byte == 0) || s.iter().all(|byte| *byte == 0) {
        return false;
    }
    let r_less_than_order = r.iter().cmp(SECP256R1_ORDER.iter()) == Ordering::Less;
    let s_within_half_order = s.iter().cmp(SECP256R1_HALF_ORDER.iter()) != Ordering::Greater;
    r_less_than_order && s_within_half_order
}

fn base64url_encode_32(input: &[u8; 32]) -> [u8; 43] {
    const ALPHABET: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
    let mut output = [0u8; 43];
    let mut output_index = 0usize;
    for offset in (0..30).step_by(3) {
        let value = ((input[offset] as u32) << 16)
            | ((input[offset + 1] as u32) << 8)
            | input[offset + 2] as u32;
        output[output_index] = ALPHABET[((value >> 18) & 0x3f) as usize];
        output[output_index + 1] = ALPHABET[((value >> 12) & 0x3f) as usize];
        output[output_index + 2] = ALPHABET[((value >> 6) & 0x3f) as usize];
        output[output_index + 3] = ALPHABET[(value & 0x3f) as usize];
        output_index += 4;
    }
    let value = ((input[30] as u32) << 16) | ((input[31] as u32) << 8);
    output[output_index] = ALPHABET[((value >> 18) & 0x3f) as usize];
    output[output_index + 1] = ALPHABET[((value >> 12) & 0x3f) as usize];
    output[output_index + 2] = ALPHABET[((value >> 6) & 0x3f) as usize];
    output
}

fn bytes_equal_slice(bytes: &Bytes, expected: &[u8]) -> bool {
    if bytes.len() != expected.len() as u32 {
        return false;
    }
    expected
        .iter()
        .enumerate()
        .all(|(index, byte)| bytes.get(index as u32) == Some(*byte))
}

fn is_json_whitespace(byte: u8) -> bool {
    matches!(byte, b' ' | b'\n' | b'\r' | b'\t')
}

fn skip_json_whitespace(json: &Bytes, mut index: u32) -> Option<u32> {
    while index < json.len() && is_json_whitespace(json.get(index)?) {
        index += 1;
    }
    Some(index)
}

fn read_json_string_end(json: &Bytes, start: u32) -> Option<u32> {
    let mut index = start;
    let mut escaped = false;
    while index < json.len() {
        let byte = json.get(index)?;
        if escaped {
            escaped = false;
        } else if byte == b'\\' {
            escaped = true;
        } else if byte == b'"' {
            return Some(index);
        }
        index += 1;
    }
    None
}

fn decode_json_string(env: &Env, json: &Bytes, start: u32, end: u32) -> Option<Bytes> {
    let mut output = Bytes::new(env);
    let mut index = start;
    while index < end {
        let byte = json.get(index)?;
        if byte != b'\\' {
            output.push_back(byte);
            index += 1;
            continue;
        }
        index += 1;
        let escaped = json.get(index)?;
        match escaped {
            b'"' => output.push_back(b'"'),
            b'\\' => output.push_back(b'\\'),
            b'/' => output.push_back(b'/'),
            b'b' => output.push_back(0x08),
            b'f' => output.push_back(0x0c),
            b'n' => output.push_back(b'\n'),
            b'r' => output.push_back(b'\r'),
            b't' => output.push_back(b'\t'),
            _ => return None,
        }
        index += 1;
    }
    Some(output)
}

fn extract_json_string_field(env: &Env, json: &Bytes, field: &[u8]) -> Option<Bytes> {
    let mut index = 0u32;
    while index < json.len() {
        let byte = json.get(index)?;
        if byte != b'"' {
            index += 1;
            continue;
        }

        let token_start = index + 1;
        let token_end = read_json_string_end(json, token_start)?;
        let after_token = skip_json_whitespace(json, token_end + 1)?;
        if json.get(after_token) == Some(b':') {
            let is_target_field = token_end - token_start == field.len() as u32
                && field.iter().enumerate().all(|(offset, expected)| {
                    json.get(token_start + offset as u32) == Some(*expected)
                });
            if is_target_field {
                let value_quote = skip_json_whitespace(json, after_token + 1)?;
                if json.get(value_quote) != Some(b'"') {
                    return None;
                }
                let value_start = value_quote + 1;
                let value_end = read_json_string_end(json, value_start)?;
                return decode_json_string(env, json, value_start, value_end);
            }
        }
        index = token_end + 1;
    }
    None
}
