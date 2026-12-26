#![no_std]
use soroban_sdk::{
    contract, contractevent, contractimpl, contracttype, Address, BytesN, Env, String, Vec,
};

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct RelayerRegistered {
    #[topic]
    pub relayer: Address,
    pub min_tip_stroops: i128,
    pub region: String,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct RelayerActiveChanged {
    #[topic]
    pub relayer: Address,
    pub active: bool,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct RelayRecorded {
    #[topic]
    pub relayer: Address,
    pub tx_hash: BytesN<32>,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct RelayVerified {
    #[topic]
    pub relayer: Address,
    #[topic]
    pub sender: Address,
    pub tx_hash: BytesN<32>,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct RelayerInfo {
    pub address: Address,
    pub sms_gateway: String,
    pub min_tip_stroops: i128,
    pub region: String,
    pub relays_completed: u64,
    pub verified_relays: u64,
    pub last_active_ledger: u32,
    pub active: bool,
}

#[contracttype]
#[derive(Clone)]
enum DataKey {
    Relayer(Address),
    RelayerList,
    RelayedTx(BytesN<32>),
    VerifiedTx(BytesN<32>),
}

#[contract]
pub struct RelayerRegistryContract;

#[contractimpl]
impl RelayerRegistryContract {
    /// Register or update a community relayer node for decentralized discovery.
    pub fn register_relayer(
        env: Env,
        relayer: Address,
        sms_gateway: String,
        min_tip_stroops: i128,
        region: String,
    ) {
        relayer.require_auth();
        assert!(min_tip_stroops >= 0, "min_tip_stroops must be non-negative");

        let mut list: Vec<Address> = env
            .storage()
            .persistent()
            .get(&DataKey::RelayerList)
            .unwrap_or_else(|| Vec::new(&env));

        let existing: Option<RelayerInfo> = env
            .storage()
            .persistent()
            .get(&DataKey::Relayer(relayer.clone()));

        if existing.is_none() {
            list.push_back(relayer.clone());
            env.storage().persistent().set(&DataKey::RelayerList, &list);
        }

        let (relays_completed, verified_relays) = existing
            .map(|r| (r.relays_completed, r.verified_relays))
            .unwrap_or((0, 0));

        let info = RelayerInfo {
            address: relayer.clone(),
            sms_gateway,
            min_tip_stroops,
            region: region.clone(),
            relays_completed,
            verified_relays,
            last_active_ledger: env.ledger().sequence(),
            active: true,
        };

        env.storage()
            .persistent()
            .set(&DataKey::Relayer(relayer.clone()), &info);

        RelayerRegistered {
            relayer,
            min_tip_stroops,
            region,
        }
        .publish(&env);
    }

    /// Toggle active status for an existing relayer.
    pub fn set_active(env: Env, relayer: Address, active: bool) {
        relayer.require_auth();
        let mut info: RelayerInfo = env
            .storage()
            .persistent()
            .get(&DataKey::Relayer(relayer.clone()))
            .expect("Relayer not registered");
        info.active = active;
        info.last_active_ledger = env.ledger().sequence();
        env.storage()
            .persistent()
            .set(&DataKey::Relayer(relayer.clone()), &info);

        RelayerActiveChanged { relayer, active }.publish(&env);
    }

    /// Record a completed fee-bump relay on-chain (deduplicated by inner tx hash).
    pub fn record_relay(env: Env, relayer: Address, tx_hash: BytesN<32>) -> u64 {
        relayer.require_auth();

        let tx_key = DataKey::RelayedTx(tx_hash.clone());
        if env.storage().persistent().has(&tx_key) {
            panic!("Relay already recorded for this tx_hash");
        }
        env.storage().persistent().set(&tx_key, &true);

        let mut info: RelayerInfo = env
            .storage()
            .persistent()
            .get(&DataKey::Relayer(relayer.clone()))
            .expect("Relayer not registered");

        info.relays_completed += 1;
        info.last_active_ledger = env.ledger().sequence();
        env.storage()
            .persistent()
            .set(&DataKey::Relayer(relayer.clone()), &info);

        RelayRecorded { relayer, tx_hash }.publish(&env);

        info.relays_completed
    }

    /// Co-sign / attest a completed relay from a sender/client account so reputation
    /// is backed by third-party confirmations rather than only self-reporting.
    pub fn confirm_relay(env: Env, sender: Address, relayer: Address, tx_hash: BytesN<32>) -> u64 {
        sender.require_auth();
        assert!(sender != relayer, "Relayer cannot self-confirm");

        let verify_key = DataKey::VerifiedTx(tx_hash.clone());
        if env.storage().persistent().has(&verify_key) {
            panic!("Relay already confirmed for this tx_hash");
        }
        env.storage().persistent().set(&verify_key, &true);

        let mut info: RelayerInfo = env
            .storage()
            .persistent()
            .get(&DataKey::Relayer(relayer.clone()))
            .expect("Relayer not registered");

        info.verified_relays += 1;
        info.last_active_ledger = env.ledger().sequence();
        env.storage()
            .persistent()
            .set(&DataKey::Relayer(relayer.clone()), &info);

        RelayVerified {
            relayer,
            sender,
            tx_hash,
        }
        .publish(&env);

        info.verified_relays
    }

    pub fn get_relayer(env: Env, relayer: Address) -> Option<RelayerInfo> {
        env.storage().persistent().get(&DataKey::Relayer(relayer))
    }

    pub fn relayer_count(env: Env) -> u32 {
        let list: Vec<Address> = env
            .storage()
            .persistent()
            .get(&DataKey::RelayerList)
            .unwrap_or_else(|| Vec::new(&env));
        list.len()
    }

    /// Paginated relayer discovery to stay well within Soroban CPU/memory budgets.
    pub fn list_relayers_page(env: Env, offset: u32, limit: u32) -> Vec<RelayerInfo> {
        let list: Vec<Address> = env
            .storage()
            .persistent()
            .get(&DataKey::RelayerList)
            .unwrap_or_else(|| Vec::new(&env));

        let mut out = Vec::new(&env);
        let len = list.len();
        if offset >= len || limit == 0 {
            return out;
        }
        let end = offset.saturating_add(limit).min(len);
        for i in offset..end {
            if let Some(addr) = list.get(i) {
                if let Some(info) = env.storage().persistent().get(&DataKey::Relayer(addr)) {
                    out.push_back(info);
                }
            }
        }
        out
    }

    /// Paginated active-only relayer discovery.
    pub fn list_active_relayers(env: Env, offset: u32, limit: u32) -> Vec<RelayerInfo> {
        let list: Vec<Address> = env
            .storage()
            .persistent()
            .get(&DataKey::RelayerList)
            .unwrap_or_else(|| Vec::new(&env));

        let mut out = Vec::new(&env);
        if limit == 0 {
            return out;
        }

        let mut matched: u32 = 0;
        for addr in list.iter() {
            if let Some(info) = env
                .storage()
                .persistent()
                .get::<DataKey, RelayerInfo>(&DataKey::Relayer(addr))
            {
                if info.active {
                    if matched >= offset && out.len() < limit {
                        out.push_back(info);
                    }
                    matched += 1;
                    if out.len() >= limit {
                        break;
                    }
                }
            }
        }
        out
    }

    pub fn list_relayers(env: Env) -> Vec<RelayerInfo> {
        Self::list_relayers_page(env, 0, 50)
    }
}

#[cfg(test)]
mod test;
