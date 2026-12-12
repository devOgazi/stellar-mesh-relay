#![no_std]
use soroban_sdk::{contract, contractimpl, contracttype, Address, BytesN, Env, String, Vec};

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct RelayerInfo {
    pub address: Address,
    pub sms_gateway: String,
    pub min_tip_stroops: i128,
    pub region: String,
    pub relays_completed: u64,
    pub active: bool,
}

#[contracttype]
#[derive(Clone)]
enum DataKey {
    Relayer(Address),
    RelayerList,
    RelayedTx(BytesN<32>),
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

        let relays_completed = existing.map(|r| r.relays_completed).unwrap_or(0);

        let info = RelayerInfo {
            address: relayer.clone(),
            sms_gateway,
            min_tip_stroops,
            region,
            relays_completed,
            active: true,
        };

        env.storage()
            .persistent()
            .set(&DataKey::Relayer(relayer), &info);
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
        env.storage()
            .persistent()
            .set(&DataKey::Relayer(relayer), &info);
    }

    /// Record a completed fee-bump relay on-chain (deduplicated by inner tx hash).
    pub fn record_relay(env: Env, relayer: Address, tx_hash: BytesN<32>) -> u64 {
        relayer.require_auth();

        let tx_key = DataKey::RelayedTx(tx_hash);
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
        env.storage()
            .persistent()
            .set(&DataKey::Relayer(relayer), &info);

        info.relays_completed
    }

    pub fn get_relayer(env: Env, relayer: Address) -> Option<RelayerInfo> {
        env.storage().persistent().get(&DataKey::Relayer(relayer))
    }

    pub fn list_relayers(env: Env) -> Vec<RelayerInfo> {
        let list: Vec<Address> = env
            .storage()
            .persistent()
            .get(&DataKey::RelayerList)
            .unwrap_or_else(|| Vec::new(&env));

        let mut out = Vec::new(&env);
        for addr in list.iter() {
            if let Some(info) = env.storage().persistent().get(&DataKey::Relayer(addr)) {
                out.push_back(info);
            }
        }
        out
    }
}

#[cfg(test)]
mod test;
