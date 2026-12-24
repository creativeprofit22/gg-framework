//! Removes the API key and settings file left by the retired Azure connection.

use std::path::Path;

const KEYRING_SERVICE: &str = "com.ggcoder.app.azure-openai";
const KEYRING_ACCOUNT: &str = "api-key";
const METADATA_FILE: &str = "gg-app-azure.json";

/// Off the startup path: a locked credential vault can be slow to answer.
pub(crate) fn spawn_azure_cleanup() {
    std::thread::spawn(|| {
        if !remove_metadata(&crate::home_dir().join(".gg")) {
            log::warn!("Could not remove the retired Azure settings file");
        }
        if !remove_key() {
            log::warn!("Could not remove the retired Azure key from the credential vault");
        }
    });
}

fn remove_key() -> bool {
    keyring::v1::Entry::new(KEYRING_SERVICE, KEYRING_ACCOUNT).is_ok_and(|entry| {
        matches!(
            entry.delete_credential(),
            Ok(()) | Err(keyring::v1::Error::NoEntry)
        )
    })
}

fn remove_metadata(dir: &Path) -> bool {
    match std::fs::remove_file(dir.join(METADATA_FILE)) {
        Ok(()) => true,
        Err(error) => error.kind() == std::io::ErrorKind::NotFound,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn removes_only_the_azure_file_and_accepts_a_missing_one() {
        let dir = std::env::temp_dir().join(format!("gg-azure-cleanup-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join(METADATA_FILE), "{}").unwrap();
        std::fs::write(dir.join("gg-app.json"), "{}").unwrap();
        assert!(remove_metadata(&dir));
        assert!(!dir.join(METADATA_FILE).exists());
        assert!(dir.join("gg-app.json").exists());
        assert!(remove_metadata(&dir));
        std::fs::remove_dir_all(dir).unwrap();
    }
}
