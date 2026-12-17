import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
} from 'node:crypto';

const ALGORITHM = 'aes-256-gcm';
const AUTH_TAG_LENGTH = 16;
const IV_LENGTH = 12;

function getEncryptionKey(): Buffer {
  const rawSecret =
    process.env.INTEGRATIONS_ENCRYPTION_KEY ||
    process.env.ZOTERO_ENCRYPTION_KEY ||
    process.env.ENCRYPTION_SECRET;

  if (!rawSecret) {
    // Only dev/test may use the built-in key; any other environment must configure a secret
    const env = process.env.NODE_ENV;
    if (env !== 'development' && env !== 'test') {
      throw new Error(
        'CRITICAL: INTEGRATIONS_ENCRYPTION_KEY or ENCRYPTION_SECRET must be configured outside development/test environments.',
      );
    }
    return createHash('sha256')
      .update('flux-default-vault-secure-token-encryption-key-32b')
      .digest();
  }
  return createHash('sha256').update(rawSecret).digest();
}

/**
 * Encrypts a sensitive string using AES-256-GCM.
 * Output format: "ivHex:authTagHex:ciphertextHex"
 */
export function encryptToken(plaintext: string): string {
  if (!plaintext) {
    throw new Error('Plaintext cannot be empty');
  }
  const iv = randomBytes(IV_LENGTH);
  const cipher = createCipheriv(ALGORITHM, getEncryptionKey(), iv, {
    authTagLength: AUTH_TAG_LENGTH,
  });

  let encrypted = cipher.update(plaintext, 'utf8', 'hex');
  encrypted += cipher.final('hex');

  const authTag = cipher.getAuthTag();
  return `${iv.toString('hex')}:${authTag.toString('hex')}:${encrypted}`;
}

/**
 * Decrypts an encrypted payload formatted as "ivHex:authTagHex:ciphertextHex".
 */
export function decryptToken(cipherPayload: string): string {
  if (!cipherPayload) {
    throw new Error('Cipher payload cannot be empty');
  }
  const parts = cipherPayload.split(':');
  if (parts.length !== 3) {
    throw new Error(
      'Invalid cipher payload format; expected iv:authTag:ciphertext',
    );
  }

  const [ivHex, authTagHex, encryptedHex] = parts;
  const iv = Buffer.from(ivHex, 'hex');
  const authTag = Buffer.from(authTagHex, 'hex');

  if (iv.length !== IV_LENGTH) {
    throw new Error(`Invalid IV length; expected ${IV_LENGTH} bytes`);
  }

  if (authTag.length !== AUTH_TAG_LENGTH) {
    throw new Error(
      `Invalid authentication tag length; expected ${AUTH_TAG_LENGTH} bytes`,
    );
  }

  const decipher = createDecipheriv(ALGORITHM, getEncryptionKey(), iv, {
    authTagLength: AUTH_TAG_LENGTH,
  });
  decipher.setAuthTag(authTag);

  let decrypted = decipher.update(encryptedHex, 'hex', 'utf8');
  decrypted += decipher.final('utf8');

  return decrypted;
}
