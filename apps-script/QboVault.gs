/**
 * QboVault.gs - PCW/PRO Timesheet backend (v151)
 *
 * Keeps the QuickBooks connection's refresh token and company (realm) id ENCRYPTED in Script
 * Properties, as Intuit's security requirements ask ("Encrypt the refresh token with a symmetric
 * algorithm (3DES or AES)... Store your AES key in your app, in a separate configuration"):
 *
 *   - AES-256 in CTR mode, with a fresh 16-byte counter block (IV) for every value sealed,
 *   - and an HMAC-SHA256 over the version, IV and ciphertext with a second key, checked before
 *     anything is decrypted (a value that was changed, or sealed with another key, is refused).
 *
 * The two keys (32 bytes each) are made once, at random, and kept in the script owner's USER
 * properties (QBO_VAULT_KEY) - not in Script Properties beside what they protect, and not in this
 * public repository. If that key is ever lost the sealed values cannot be read: the office then
 * forgets the connection and the app asks for Connect QuickBooks again. Nothing else is lost.
 *
 * Sealed form: 'v1.' + base64(iv) + '.' + base64(ciphertext) + '.' + base64(mac)
 * Only the forward AES cipher is needed (CTR decrypts with the same keystream). It is checked in
 * the tests against the FIPS-197 AES-256 example and against Node's own aes-256-ctr.
 */
var QBO_VAULT_ = (function () {
  function rotl8(x, s) { return ((x << s) | (x >> (8 - s))) & 0xff; }
  var S = new Array(256);
  (function () {                                    // the AES S-box, generated (FIPS-197 5.1.1)
    var p = 1, q = 1;
    do {
      p = (p ^ ((p << 1) & 0xff) ^ ((p & 0x80) ? 0x1b : 0)) & 0xff;           // p * 3
      q ^= q << 1; q ^= q << 2; q ^= q << 4; q &= 0xff; if (q & 0x80) q ^= 0x09; // q / 3
      S[p] = (q ^ rotl8(q, 1) ^ rotl8(q, 2) ^ rotl8(q, 3) ^ rotl8(q, 4) ^ 0x63) & 0xff;
    } while (p !== 1);
    S[0] = 0x63;
  })();
  function xt(b) { return ((b << 1) ^ ((b & 0x80) ? 0x1b : 0)) & 0xff; }
  function expand(key) {                            // AES-256 key schedule: 15 round keys, 240 bytes
    var w = key.slice(0, 32), rcon = 1;
    for (var i = 32; i < 240; i += 4) {
      var t0 = w[i - 4], t1 = w[i - 3], t2 = w[i - 2], t3 = w[i - 1];
      if (i % 32 === 0) { var r = t0; t0 = S[t1] ^ rcon; t1 = S[t2]; t2 = S[t3]; t3 = S[r]; rcon = xt(rcon); }
      else if (i % 32 === 16) { t0 = S[t0]; t1 = S[t1]; t2 = S[t2]; t3 = S[t3]; }
      w[i] = w[i - 32] ^ t0; w[i + 1] = w[i - 31] ^ t1; w[i + 2] = w[i - 30] ^ t2; w[i + 3] = w[i - 29] ^ t3;
    }
    return w;
  }
  function block(w, inp) {                          // one 16-byte block through the 14 rounds
    var s = inp.slice(0, 16), i, c, t;
    for (i = 0; i < 16; i++) s[i] ^= w[i];
    for (var round = 1; round <= 14; round++) {
      for (i = 0; i < 16; i++) s[i] = S[s[i]];
      t = s.slice();
      for (c = 0; c < 4; c++) for (var row = 0; row < 4; row++) s[c * 4 + row] = t[((c + row) % 4) * 4 + row];
      if (round < 14) {
        for (c = 0; c < 4; c++) {
          var a0 = s[c * 4], a1 = s[c * 4 + 1], a2 = s[c * 4 + 2], a3 = s[c * 4 + 3], all = a0 ^ a1 ^ a2 ^ a3;
          s[c * 4] = a0 ^ all ^ xt(a0 ^ a1); s[c * 4 + 1] = a1 ^ all ^ xt(a1 ^ a2);
          s[c * 4 + 2] = a2 ^ all ^ xt(a2 ^ a3); s[c * 4 + 3] = a3 ^ all ^ xt(a3 ^ a0);
        }
      }
      for (i = 0; i < 16; i++) s[i] ^= w[round * 16 + i];
    }
    return s;
  }
  function ctr(key, iv, data) {                     // CTR: the counter block counts up as one 128-bit number
    var w = expand(key), cnt = iv.slice(0, 16), out = new Array(data.length), ks = null;
    for (var i = 0; i < data.length; i++) {
      if (i % 16 === 0) {
        ks = block(w, cnt);
        for (var j = 15; j >= 0; j--) { cnt[j] = (cnt[j] + 1) & 0xff; if (cnt[j] !== 0) break; }
      }
      out[i] = data[i] ^ ks[i % 16];
    }
    return out;
  }
  return { block: function (key, inp) { return block(expand(key), inp); }, ctr: ctr };
})();

/* Apps Script hands bytes about as signed (-128..127); the cipher works on 0..255. */
function qboU_(bytes) { var o = []; for (var i = 0; i < bytes.length; i++) o.push(bytes[i] & 0xff); return o; }
function qboS_(bytes) { var o = []; for (var i = 0; i < bytes.length; i++) { var b = bytes[i] & 0xff; o.push(b > 127 ? b - 256 : b); } return o; }
function qboRandom_(n) {                            // n random bytes (Java's SecureRandom behind getUuid, hashed)
  var out = [];
  while (out.length < n) {
    out = out.concat(qboU_(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256,
      Utilities.getUuid() + Utilities.getUuid() + Date.now() + ':' + out.length)));
  }
  return out.slice(0, n);
}
/* The vault's two keys: [encryption key, mac key], 32 bytes each, kept in the owner's User properties. */
function qboVaultKeys_() {
  var up = PropertiesService.getUserProperties(), k = up.getProperty('QBO_VAULT_KEY');
  if (!k) { k = Utilities.base64Encode(qboS_(qboRandom_(64))); up.setProperty('QBO_VAULT_KEY', k); }
  var b = qboU_(Utilities.base64Decode(k));
  if (b.length !== 64) throw new Error('QBO_VAULT: the key is not whole');
  return [b.slice(0, 32), b.slice(32, 64)];
}
function qboMac_(macKey, text) {
  return qboU_(Utilities.computeHmacSha256Signature(qboS_(qboU_(Utilities.newBlob(text).getBytes())), qboS_(macKey)));
}
/* plain text -> sealed text */
function qboSeal_(plain) {
  var keys = qboVaultKeys_(), iv = qboRandom_(16);
  var ct = QBO_VAULT_.ctr(keys[0], iv, qboU_(Utilities.newBlob(String(plain)).getBytes()));
  var head = 'v1.' + Utilities.base64Encode(qboS_(iv)) + '.' + Utilities.base64Encode(qboS_(ct));
  return head + '.' + Utilities.base64Encode(qboS_(qboMac_(keys[1], head)));
}
/* sealed text -> plain text. A value that is not sealed (from before v151) comes back as it is;
 * one that fails the check throws 'QBO_VAULT ...' and is never decrypted. */
function qboOpen_(sealed) {
  sealed = String(sealed || '');
  if (sealed.indexOf('v1.') !== 0) return sealed;
  var parts = sealed.split('.');
  if (parts.length !== 4) throw new Error('QBO_VAULT: not a sealed value');
  var keys = qboVaultKeys_(), want = qboMac_(keys[1], parts[0] + '.' + parts[1] + '.' + parts[2]);
  var got = qboU_(Utilities.base64Decode(parts[3])), diff = got.length ^ want.length;
  for (var i = 0; i < want.length; i++) diff |= (got[i] || 0) ^ want[i];
  if (diff) throw new Error('QBO_VAULT: the value does not check out');
  var pt = QBO_VAULT_.ctr(keys[0], qboU_(Utilities.base64Decode(parts[1])), qboU_(Utilities.base64Decode(parts[2])));
  return Utilities.newBlob(qboS_(pt)).getDataAsString('UTF-8');
}
