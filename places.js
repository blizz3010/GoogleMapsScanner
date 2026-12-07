const GOOGLE_PLACES_URL = 'https://maps.googleapis.com/maps/api/place/nearbysearch/json';

const MIN_DELAY_MS = 400;
const MAX_REQUESTS_PER_SECOND = 2;
const NEXT_PAGE_DELAY_MS = 2000;
const MAX_RETRIES = 3;

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

class PlacesClient {
  constructor({ apiKey, maxCalls = 3000 }) {
    if (!apiKey) {
      throw new Error('Missing GOOGLE_PLACES_API_KEY environment variable');
    }

    this.apiKey = apiKey;
    this.maxCalls = maxCalls;
    this.apiCallsUsed = 0;
    this.lastRequestAt = 0;
    this.recentRequests = [];
  }

  async enforceRateLimit() {
    const now = Date.now();
    const sinceLast = now - this.lastRequestAt;

    if (sinceLast < MIN_DELAY_MS) {
      await sleep(MIN_DELAY_MS - sinceLast);
    }

    const oneSecondAgo = Date.now() - 1000;
    this.recentRequests = this.recentRequests.filter((ts) => ts > oneSecondAgo);

    if (this.recentRequests.length >= MAX_REQUESTS_PER_SECOND) {
      const oldest = this.recentRequests[0];
      const waitFor = 1000 - (Date.now() - oldest);
      if (waitFor > 0) {
        await sleep(waitFor);
      }
    }
  }

  async requestNearby({ lat, lng, radius, pageToken }) {
    if (this.apiCallsUsed >= this.maxCalls) {
      return { results: [], hasMore: false, limitReached: true };
    }

    await this.enforceRateLimit();

    const params = new URLSearchParams({
      key: this.apiKey,
      radius: String(radius),
    });

    if (pageToken) {
      params.set('pagetoken', pageToken);
    } else {
      params.set('location', `${lat},${lng}`);
    }

    const url = `${GOOGLE_PLACES_URL}?${params.toString()}`;

    for (let attempt = 1; attempt <= MAX_RETRIES; attempt += 1) {
      if (this.apiCallsUsed >= this.maxCalls) {
        return { results: [], hasMore: false, limitReached: true };
      }

      try {
        const response = await fetch(url);
        this.apiCallsUsed += 1;
        this.lastRequestAt = Date.now();
        this.recentRequests.push(this.lastRequestAt);

        if (!response.ok) {
          throw new Error(`HTTP ${response.status}`);
        }

        const data = await response.json();
        const canRetry = attempt < MAX_RETRIES && this.apiCallsUsed < this.maxCalls;

        if (data.status === 'INVALID_REQUEST' && pageToken && canRetry) {
          await sleep(1000 * attempt);
          continue;
        }

        if (!['OK', 'ZERO_RESULTS'].includes(data.status)) {
          if (canRetry) {
            await sleep(1000 * attempt);
            continue;
          }
          if (this.apiCallsUsed >= this.maxCalls) {
            return { results: [], hasMore: false, limitReached: true };
          }
          throw new Error(`Google Places API error: ${data.status}`);
        }

        return {
          results: data.results || [],
          hasMore: Boolean(data.next_page_token),
          nextPageToken: data.next_page_token,
          limitReached: false,
        };
      } catch (error) {
        if (attempt < MAX_RETRIES && this.apiCallsUsed < this.maxCalls) {
          await sleep(1000 * attempt);
          continue;
        }
        if (this.apiCallsUsed >= this.maxCalls) {
          return { results: [], hasMore: false, limitReached: true };
        }
        throw error;
      }
    }

    return { results: [], hasMore: false, limitReached: false };
  }

  async fetchAllNearbyPages({ lat, lng, radius = 1500 }) {
    const combined = [];

    let pageToken = null;
    let hasMore = true;

    while (hasMore) {
      const page = await this.requestNearby({ lat, lng, radius, pageToken });
      if (page.limitReached) {
        return { results: combined, limitReached: true };
      }

      combined.push(...page.results);
      hasMore = page.hasMore;
      pageToken = page.nextPageToken || null;

      if (hasMore) {
        await sleep(NEXT_PAGE_DELAY_MS);
      }
    }

    return { results: combined, limitReached: false };
  }
}

module.exports = {
  PlacesClient,
  sleep,
};
