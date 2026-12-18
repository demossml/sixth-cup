import crypto from 'node:crypto'

export function walletStatus() {
  const google = Boolean(process.env.GOOGLE_WALLET_ISSUER_ID && process.env.GOOGLE_WALLET_SA_EMAIL && process.env.GOOGLE_WALLET_SA_PRIVATE_KEY)
  // Apple Pass Type ID cert/key are issued by Apple; enable only when configured.
  const apple = Boolean(process.env.APPLE_WALLET_PASS_TYPE_ID && process.env.APPLE_WALLET_TEAM_ID && process.env.APPLE_WALLET_PASS_URL)
  return { google, apple }
}

export function googleWalletSaveUrl(input: { userId: number; cardCode: string; cups: number; cupsForFree: number; cashbackRub: number | string }) {
  const issuer = process.env.GOOGLE_WALLET_ISSUER_ID
  const email = process.env.GOOGLE_WALLET_SA_EMAIL
  const rawKey = process.env.GOOGLE_WALLET_SA_PRIVATE_KEY
  if (!issuer || !email || !rawKey) throw Object.assign(new Error('wallet_not_configured'), { code: 'wallet_not_configured' })
  const key = rawKey.includes('\\n') ? rawKey.replace(/\\n/g, '\n') : rawKey
  const now = Math.floor(Date.now() / 1000)
  const objectId = `${issuer}.sixth-cup-${input.userId}`
  const header = { alg: 'RS256', typ: 'JWT' }
  const payload = {
    iss: email,
    aud: 'google',
    typ: 'savetowallet',
    iat: now,
    origins: [(process.env.PUBLIC_BASE_URL || 'https://app.67coffee.ru').replace(/\/$/, '')],
    payload: {
      genericObjects: [{
        id: objectId,
        classId: `${issuer}.sixth_cup_loyalty`,
        state: 'ACTIVE',
        cardTitle: { defaultValue: { language: 'ru', value: '6.7 Coffee' } },
        header: { defaultValue: { language: 'ru', value: 'Карта лояльности' } },
        subheader: { defaultValue: { language: 'ru', value: `${input.cups}/${input.cupsForFree} чашек` } },
        textModulesData: [
          { id: 'card', header: 'Карта', body: input.cardCode },
          { id: 'cashback', header: 'Кэшбэк', body: `${input.cashbackRub} ₽` },
        ],
        barcode: { type: 'QR_CODE', value: `sc-card:${input.cardCode}`, alternateText: input.cardCode },
      }],
    },
  }
  const b64 = (v: unknown) => Buffer.from(JSON.stringify(v)).toString('base64url')
  const data = `${b64(header)}.${b64(payload)}`
  const signer = crypto.createSign('RSA-SHA256')
  signer.update(data)
  const sig = signer.sign(key).toString('base64url')
  return `https://pay.google.com/gp/v/save/${data}.${sig}`
}
