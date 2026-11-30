"""Add Android Keystore-backed storage for exchange testnet credentials.

The vault is native-only: credentials are encrypted with an Android Keystore
AES-GCM key and are never returned to JavaScript or written to logs/files.
"""
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
JAVA_DIR = ROOT / "android" / "app" / "src" / "main" / "java" / "com" / "dominion" / "aitradingdesk"
PLUGIN = JAVA_DIR / "TradingEnginePlugin.java"

VAULT = r'''package com.dominion.aitradingdesk;

import android.content.Context;
import android.content.SharedPreferences;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.Base64;
import java.nio.charset.StandardCharsets;
import java.security.KeyStore;
import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;

/** Encrypted local credential storage. Never expose decrypted values to WebView. */
final class CredentialVault {
    private static final String STORE = "dominion_exchange_vault";
    private static final String KEY_ALIAS = "dominion_exchange_aes_gcm_v1";
    private static final String CIPHERTEXT = "credentials_v1";
    private static final String BINANCE_ORDERS_ENABLED = "binance_testnet_orders_enabled";
    private static final String IV = "iv_v1";
    private final SharedPreferences prefs;

    CredentialVault(Context context) {
        prefs = context.getSharedPreferences(STORE, Context.MODE_PRIVATE);
    }

    synchronized void save(String apiKey, String apiSecret) throws Exception {
        if (apiKey == null || apiSecret == null ||
            apiKey.length() < 10 || apiKey.length() > 256 ||
            apiSecret.length() < 20 || apiSecret.length() > 256 ||
            apiKey.trim().length() != apiKey.length() ||
            apiSecret.trim().length() != apiSecret.length()) {
            throw new IllegalArgumentException("Invalid API credential format.");
        }
        String payload = apiKey + "\n" + apiSecret;
        Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(Cipher.ENCRYPT_MODE, getOrCreateKey());
        byte[] encrypted = cipher.doFinal(payload.getBytes(StandardCharsets.UTF_8));
        boolean committed = prefs.edit()
            .putString(IV, Base64.encodeToString(cipher.getIV(), Base64.NO_WRAP))
            .putString(CIPHERTEXT, Base64.encodeToString(encrypted, Base64.NO_WRAP))
            .commit();
        if (!committed) throw new IllegalStateException("Could not persist encrypted credentials.");
    }

    synchronized boolean hasCredentials() {
        return prefs.contains(IV) && prefs.contains(CIPHERTEXT);
    }

    synchronized boolean binanceTestnetOrdersEnabled() {
        return hasCredentials() && prefs.getBoolean(BINANCE_ORDERS_ENABLED, false);
    }

    synchronized void setBinanceTestnetOrdersEnabled(boolean enabled) throws Exception {
        if (enabled && !hasCredentials()) {
            throw new IllegalStateException("Save Binance Testnet credentials before enabling orders.");
        }
        if (!prefs.edit().putBoolean(BINANCE_ORDERS_ENABLED, enabled).commit()) {
            throw new IllegalStateException("Could not save the Testnet execution setting.");
        }
    }

    private void deleteEncryptionKeyIfUnused() throws Exception {
        if (hasCredentials()) return;
        KeyStore store = KeyStore.getInstance("AndroidKeyStore");
        store.load(null);
        if (store.containsAlias(KEY_ALIAS)) store.deleteEntry(KEY_ALIAS);
    }

    /** Decrypt only for native in-process exchange use; never bridge this result to JS. */
    synchronized String[] loadForNativeUse() throws Exception {
        String encodedIv = prefs.getString(IV, null);
        String encodedCiphertext = prefs.getString(CIPHERTEXT, null);
        if (encodedIv == null || encodedCiphertext == null) {
            throw new IllegalStateException("No saved Testnet credentials.");
        }
        byte[] iv = Base64.decode(encodedIv, Base64.NO_WRAP);
        byte[] ciphertext = Base64.decode(encodedCiphertext, Base64.NO_WRAP);
        Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(Cipher.DECRYPT_MODE, getOrCreateKey(), new GCMParameterSpec(128, iv));
        String payload = new String(cipher.doFinal(ciphertext), StandardCharsets.UTF_8);
        int separator = payload.indexOf('\n');
        if (separator <= 0 || separator == payload.length() - 1) {
            throw new IllegalStateException("Stored credential data is invalid.");
        }
        return new String[] { payload.substring(0, separator), payload.substring(separator + 1) };
    }

    synchronized void clear() throws Exception {
        if (!prefs.edit().remove(IV).remove(CIPHERTEXT).remove(BINANCE_ORDERS_ENABLED).commit()) {
            throw new IllegalStateException("Could not clear stored Binance Testnet credentials.");
        }
        deleteEncryptionKeyIfUnused();
    }

    synchronized void savePhoneBridgeConfig(String endpoint, String secret) throws Exception {
        java.net.URI uri = new java.net.URI(endpoint);
        if (!"https".equals(uri.getScheme()) || uri.getHost() == null ||
            uri.getUserInfo() != null || uri.getQuery() != null || uri.getFragment() != null ||
            !"/api/crypto/phone/status".equals(uri.getPath()) ||
            secret == null || secret.length() < 32 || secret.length() > 512) {
            throw new IllegalArgumentException("Invalid phone bridge configuration.");
        }
        Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(Cipher.ENCRYPT_MODE, getOrCreatePhoneBridgeKey());
        byte[] encrypted = cipher.doFinal(secret.getBytes(StandardCharsets.UTF_8));
        boolean committed = prefs.edit()
            .putString("phone_bridge_endpoint_v1", endpoint)
            .putString("phone_bridge_iv_v1", Base64.encodeToString(cipher.getIV(), Base64.NO_WRAP))
            .putString("phone_bridge_secret_v1", Base64.encodeToString(encrypted, Base64.NO_WRAP))
            .commit();
        if (!committed) throw new IllegalStateException("Could not save phone bridge configuration.");
    }

    synchronized boolean hasPhoneBridgeConfig() {
        return prefs.contains("phone_bridge_endpoint_v1") &&
            prefs.contains("phone_bridge_iv_v1") && prefs.contains("phone_bridge_secret_v1");
    }

    synchronized String[] loadPhoneBridgeConfig() throws Exception {
        if (!hasPhoneBridgeConfig()) return null;
        String endpoint = prefs.getString("phone_bridge_endpoint_v1", null);
        byte[] iv = Base64.decode(prefs.getString("phone_bridge_iv_v1", ""), Base64.NO_WRAP);
        byte[] ciphertext = Base64.decode(prefs.getString("phone_bridge_secret_v1", ""), Base64.NO_WRAP);
        Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(Cipher.DECRYPT_MODE, getOrCreatePhoneBridgeKey(), new GCMParameterSpec(128, iv));
        String secret = new String(cipher.doFinal(ciphertext), StandardCharsets.UTF_8);
        return new String[] { endpoint, secret };
    }

    synchronized String phoneBridgeEndpoint() {
        return prefs.getString("phone_bridge_endpoint_v1", "");
    }

    synchronized void clearPhoneBridgeConfig() throws Exception {
        if (!prefs.edit().remove("phone_bridge_endpoint_v1")
            .remove("phone_bridge_iv_v1").remove("phone_bridge_secret_v1").commit()) {
            throw new IllegalStateException("Could not clear phone bridge configuration.");
        }
        KeyStore store = KeyStore.getInstance("AndroidKeyStore");
        store.load(null);
        if (store.containsAlias("dominion_phone_bridge_aes_gcm_v1")) {
            store.deleteEntry("dominion_phone_bridge_aes_gcm_v1");
        }
    }

    private SecretKey getOrCreatePhoneBridgeKey() throws Exception {
        final String alias = "dominion_phone_bridge_aes_gcm_v1";
        KeyStore store = KeyStore.getInstance("AndroidKeyStore");
        store.load(null);
        if (store.containsAlias(alias)) {
            return ((KeyStore.SecretKeyEntry) store.getEntry(alias, null)).getSecretKey();
        }
        KeyGenerator generator = KeyGenerator.getInstance(
            KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore");
        generator.init(new KeyGenParameterSpec.Builder(
            alias, KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .setRandomizedEncryptionRequired(true)
            .build());
        return generator.generateKey();
    }

    private SecretKey getOrCreateKey() throws Exception {
        KeyStore store = KeyStore.getInstance("AndroidKeyStore");
        store.load(null);
        if (store.containsAlias(KEY_ALIAS)) {
            return ((KeyStore.SecretKeyEntry) store.getEntry(KEY_ALIAS, null)).getSecretKey();
        }
        KeyGenerator generator = KeyGenerator.getInstance(
            KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore");
        generator.init(new KeyGenParameterSpec.Builder(
            KEY_ALIAS,
            KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .setRandomizedEncryptionRequired(true)
            .build());
        return generator.generateKey();
    }
}
'''

def main():
    if not PLUGIN.exists():
        raise SystemExit("Generated TradingEnginePlugin.java not found.")
    JAVA_DIR.mkdir(parents=True, exist_ok=True)
    (JAVA_DIR / "CredentialVault.java").write_text(VAULT, encoding="utf-8")
    text = PLUGIN.read_text(encoding="utf-8")
    def append_methods(methods: str) -> None:
        nonlocal text
        marker = "\n}"
        index = text.rfind(marker)
        if index < 0:
            raise SystemExit("Could not find end of TradingEnginePlugin class.")
        text = text[:index] + "\n" + methods + text[index:]

    if "saveBinanceTestnetCredentials" not in text:
        append_methods(r'''
    @PluginMethod
    public void saveBinanceTestnetCredentials(PluginCall call) {
        String apiKey = call.getString("apiKey");
        String apiSecret = call.getString("apiSecret");
        try {
            new CredentialVault(getContext()).save(apiKey, apiSecret);
            JSObject result = new JSObject();
            result.put("saved", true);
            result.put("storage", "ANDROID_KEYSTORE_AES_GCM");
            call.resolve(result);
        } catch (IllegalArgumentException error) {
            call.reject("The API credentials are not in an accepted format.");
        } catch (Exception error) {
            call.reject("Could not securely save the Testnet credentials.");
        }
    }

    @PluginMethod
    public void binanceTestnetCredentialStatus(PluginCall call) {
        JSObject result = new JSObject();
        result.put("saved", new CredentialVault(getContext()).hasCredentials());
        result.put("storage", "ANDROID_KEYSTORE_AES_GCM");
        call.resolve(result);
    }

    @PluginMethod
    public void getBinanceTestnetAccount(PluginCall call) {
        String[] credentials = null;
        try {
            credentials = new CredentialVault(getContext()).loadForNativeUse();
            if (!com.chaquo.python.Python.isStarted()) {
                com.chaquo.python.Python.start(
                    new com.chaquo.python.android.AndroidPlatform(getContext()));
            }
            com.chaquo.python.PyObject module = com.chaquo.python.Python.getInstance()
                .getModule("engine.binance_android");
            String json = module.callAttr("account_summary", credentials[0], credentials[1]).toString();
            JSObject result = new JSObject(json);
            call.resolve(result);
        } catch (Exception error) {
            call.reject("Could not read the Binance Spot Testnet account. Check the saved Testnet credentials and network.");
        } finally {
            if (credentials != null) {
                credentials[0] = null;
                credentials[1] = null;
            }
        }
    }

    @PluginMethod
    public void clearBinanceTestnetCredentials(PluginCall call) {
        try {
            new CredentialVault(getContext()).clear();
            JSObject result = new JSObject();
            result.put("cleared", true);
            call.resolve(result);
        } catch (Exception error) {
            call.reject("Could not clear the saved Testnet credentials.");
        }
    }
''');

    if "binanceTestnetOrdersEnabled" not in text:
        append_methods(r'''
    @PluginMethod
    public void binanceTestnetOrdersEnabled(PluginCall call) {
        JSObject result = new JSObject();
        CredentialVault vault = new CredentialVault(getContext());
        result.put("enabled", vault.binanceTestnetOrdersEnabled());
        result.put("storage", "ANDROID_PRIVATE_PREFERENCES");
        call.resolve(result);
    }

    @PluginMethod
    public void setBinanceTestnetOrdersEnabled(PluginCall call) {
        Boolean enabled = call.getBoolean("enabled");
        if (enabled == null) {
            call.reject("A Testnet execution setting is required.");
            return;
        }
        try {
            CredentialVault vault = new CredentialVault(getContext());
            vault.setBinanceTestnetOrdersEnabled(enabled);
            JSObject result = new JSObject();
            result.put("enabled", vault.binanceTestnetOrdersEnabled());
            call.resolve(result);
        } catch (Exception error) {
            call.reject("Could not change the Binance Testnet execution setting.");
        }
    }
''');


    if "savePhoneBridgeConfig" not in text:
        append_methods(r'''
    @PluginMethod
    public void savePhoneBridgeConfig(PluginCall call) {
        try {
            String endpoint = call.getString("endpoint");
            String secret = call.getString("secret");
            new CredentialVault(getContext()).savePhoneBridgeConfig(endpoint, secret);
            JSObject result = new JSObject();
            result.put("saved", true);
            result.put("storage", "ANDROID_KEYSTORE_AES_GCM_SEPARATE_KEY");
            call.resolve(result);
        } catch (IllegalArgumentException error) {
            call.reject("The HTTPS phone bridge URL or secret format is invalid.");
        } catch (Exception error) {
            call.reject("Could not securely save the phone bridge configuration.");
        }
    }

    @PluginMethod
    public void phoneBridgeConfigStatus(PluginCall call) {
        CredentialVault vault = new CredentialVault(getContext());
        JSObject result = new JSObject();
        result.put("configured", vault.hasPhoneBridgeConfig());
        result.put("endpoint", vault.phoneBridgeEndpoint());
        call.resolve(result);
    }

    @PluginMethod
    public void clearPhoneBridgeConfig(PluginCall call) {
        try {
            new CredentialVault(getContext()).clearPhoneBridgeConfig();
            JSObject result = new JSObject();
            result.put("cleared", true);
            call.resolve(result);
        } catch (Exception error) {
            call.reject("Could not clear the phone bridge configuration.");
        }
    }
''');

    PLUGIN.write_text(text, encoding="utf-8")
    print("Configured Android Keystore-backed credential vault.")

if __name__ == "__main__":
    main()
