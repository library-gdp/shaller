package app.shaller.mobile;

import android.content.Context;
import android.content.SharedPreferences;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.Base64;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.security.KeyStore;
import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;

final class SessionStore {
    private static final String ALIAS = "shaller.session";
    private final SharedPreferences storage;

    SessionStore(Context context) {
        storage = context.getSharedPreferences(ALIAS, Context.MODE_PRIVATE);
    }

    private SecretKey key() throws GeneralSecurityException, IOException {
        KeyStore store = KeyStore.getInstance("AndroidKeyStore");
        store.load(null);
        if (store.containsAlias(ALIAS)) return (SecretKey) store.getKey(ALIAS, null);
        KeyGenerator generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore");
        generator.init(new KeyGenParameterSpec.Builder(ALIAS,
                KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .build());
        return generator.generateKey();
    }

    private Cipher cipher(int mode) throws GeneralSecurityException, IOException {
        Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
        if (mode == Cipher.ENCRYPT_MODE) {
            cipher.init(mode, key());
        } else {
            byte[] iv = Base64.decode(storage.getString("iv", ""), Base64.NO_WRAP);
            cipher.init(mode, key(), new GCMParameterSpec(128, iv));
        }
        cipher.updateAAD(BuildConfig.ORIGIN.getBytes(StandardCharsets.UTF_8));
        return cipher;
    }

    String read() throws IOException {
        String sealed = storage.getString("session", null);
        if (sealed == null) return null;
        try {
            byte[] bytes = cipher(Cipher.DECRYPT_MODE).doFinal(Base64.decode(sealed, Base64.NO_WRAP));
            return new String(bytes, StandardCharsets.UTF_8);
        } catch (GeneralSecurityException | IllegalArgumentException unavailable) {
            storage.edit().clear().apply();
            return null;
        }
    }

    void write(String value) throws GeneralSecurityException, IOException {
        SharedPreferences.Editor edit = storage.edit().clear();
        if (value != null) {
            Cipher cipher = cipher(Cipher.ENCRYPT_MODE);
            byte[] sealed = cipher.doFinal(value.getBytes(StandardCharsets.UTF_8));
            edit.putString("iv", Base64.encodeToString(cipher.getIV(), Base64.NO_WRAP));
            edit.putString("session", Base64.encodeToString(sealed, Base64.NO_WRAP));
        }
        if (!edit.commit()) throw new IOException();
    }
}
