import type { BluelinkTokens, RequestProps } from './base'
import { kiaAuthHeaders } from './europe-fingerprint'
import { UserFacingError } from '../user-error'
import Url from 'url'

const CCI_HOST = 'https://cci-api-eu.kia.com'

export class KiaAuthError extends UserFacingError {
  constructor(
    message: string,
    public readonly retryable: boolean,
  ) {
    super(message)
    this.name = 'KiaAuthError'
  }
}

interface AuthResponse {
  resp: Record<string, any>
  json: any
  cookies: string
}

const tokenNames = [
  'accessToken',
  'refreshToken',
  'exchangeableAccessToken',
  'exchangeableRefreshToken',
  'nonCcsToken',
  'nonCcsRefreshToken',
  'idToken',
] as const

function tokenFields(data: Record<string, any>, previous: Record<string, string> = {}): Record<string, string> {
  return Object.fromEntries(
    tokenNames.map((name) => [name, typeof data[name] === 'string' && data[name] ? data[name] : previous[name] || '']),
  )
}

export class KiaEuropeAuth {
  constructor(
    private request: (props: RequestProps) => Promise<AuthResponse>,
    private timezone: string,
  ) {}

  private async send(props: Omit<RequestProps, 'validResponseFunction'>, stage: string): Promise<AuthResponse> {
    let response: AuthResponse
    try {
      response = await this.request({
        ...props,
        noAuth: true,
        disableAdditionalHeaders: true,
        validResponseFunction: (resp) => ({ valid: resp.statusCode === 200, retry: false }),
      })
    } catch {
      throw new KiaAuthError('Could not connect to Kia authentication. Check your connection and try again.', true)
    }
    if (response.resp.statusCode !== 200) {
      const code = response.json?.code
      const detail = typeof code === 'number' ? `, code ${code}` : ''
      throw new KiaAuthError(
        `Kia ${stage} failed (HTTP ${response.resp.statusCode}${detail}). Try again later.`,
        response.resp.statusCode === 408 || response.resp.statusCode === 429 || response.resp.statusCode >= 500,
      )
    }
    if (!response.json || typeof response.json !== 'object' || Array.isArray(response.json)) {
      throw new KiaAuthError(`Kia returned an invalid ${stage} response. Try again later.`, true)
    }
    return response
  }

  async completeLogin(callbackUrl: string, deviceId: string): Promise<BluelinkTokens> {
    const redirect = Url.parse(callbackUrl, true)
    const code = redirect.query.code
    if (
      redirect.protocol !== 'https:' ||
      redirect.host !== 'oneapp.kia.com' ||
      redirect.pathname !== '/redirect' ||
      redirect.query.error ||
      typeof code !== 'string' ||
      !code
    ) {
      throw new UserFacingError('Kia sign-in did not complete. Try signing in again.')
    }
    const response = await this.send(
      {
        url: `${CCI_HOST}/auth/v1/token?code=${encodeURIComponent(code)}`,
        method: 'POST',
        headers: kiaAuthHeaders(deviceId, this.timezone),
      },
      'token exchange',
    )
    return await this.exchange(deviceId, tokenFields(response.json))
  }

  async refresh(
    cached: BluelinkTokens,
    saveRotatedSession?: (tokens: BluelinkTokens) => void,
  ): Promise<BluelinkTokens | undefined> {
    const previous = cached.additionalTokens
    if (!cached.authId || !previous) return undefined
    // Read the original Kia WebView token names without resetting the cache.
    const fields = tokenFields({
      ...previous,
      accessToken: previous.accessToken || previous.access,
      refreshToken: previous.refreshToken || previous.refresh || cached.refreshToken,
      exchangeableAccessToken: previous.exchangeableAccessToken || previous.exchangeableAccess,
      exchangeableRefreshToken: previous.exchangeableRefreshToken || previous.exchangeableRefresh,
    })
    if (!fields.accessToken || !fields.refreshToken || !fields.nonCcsToken) return undefined
    if (previous.pendingCcsExchange === 'true') {
      try {
        return await this.exchange(cached.authId, fields)
      } catch (error) {
        // A temporary failure can be retried next run with this same session.
        // If Kia rejects it, make one bounded attempt to refresh it below.
        if (!(error instanceof KiaAuthError) || error.retryable) throw error
      }
    }
    const body = JSON.stringify(fields)
    const response = await this.send(
      {
        url: `${CCI_HOST}/auth/v2/token-refresh`,
        method: 'POST',
        data: body,
        headers: kiaAuthHeaders(cached.authId, this.timezone, body),
      },
      'session refresh',
    )
    const refreshed = tokenFields(response.json, fields)
    const cookieToken = response.cookies
      .split(';')
      .map((cookie) => cookie.trim())
      .find((cookie) => cookie.startsWith('t='))
      ?.slice(2)
    if (cookieToken) refreshed.exchangeableAccessToken = cookieToken
    // The refresh token may be single-use. Save its replacement before the
    // separate vehicle exchange, which can fail or outlive a Shortcut run.
    saveRotatedSession?.({
      ...cached,
      refreshToken: refreshed.refreshToken!,
      expiry: 0,
      additionalTokens: { ...refreshed, pendingCcsExchange: 'true' },
    })
    return await this.exchange(cached.authId, refreshed)
  }

  private async exchange(deviceId: string, fields: Record<string, string>): Promise<BluelinkTokens> {
    if (!fields.accessToken || !fields.refreshToken || !fields.nonCcsToken) {
      throw new UserFacingError('Kia token exchange returned an incomplete session. Try signing in again.')
    }
    const response = await this.send(
      {
        url: `${CCI_HOST}/auth/v1/token-exchange?serviceType=CCS`,
        method: 'POST',
        headers: {
          ...kiaAuthHeaders(deviceId, this.timezone),
          authorization: `Bearer ${fields.accessToken.replace(/^Bearer\s+/i, '')}`,
          Authentication: fields.nonCcsToken,
          'exchangeable-token': fields.exchangeableAccessToken || '',
          'non-ccs-token': fields.nonCcsToken,
        },
      },
      'vehicle token exchange',
    )
    const accessToken = response.json.accessToken || response.json.ccsAccessToken
    if (typeof accessToken !== 'string' || !accessToken) {
      throw new UserFacingError('Kia returned no vehicle access token. Try signing in again.')
    }
    const seconds = Number(response.json.expiresTime)
    return {
      accessToken: `Bearer ${accessToken.replace(/^Bearer\s+/i, '')}`,
      refreshToken: fields.refreshToken,
      authId: deviceId,
      expiry: Math.floor(Date.now() / 1000) + (Number.isFinite(seconds) && seconds > 0 ? seconds : 3600),
      additionalTokens: fields,
    }
  }
}
