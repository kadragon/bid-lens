import type {
  BidApiResponse,
  BidAttachmentItem,
  BidItem,
  ProposalRequestAttachment,
} from "./types";

const MAX_ROWS_PER_PAGE = 500;
const MAX_TIMEOUT_RETRIES = 1;
const PROPOSAL_FILE_KEYWORD = "제안";

export interface BidClientConfig {
  proxyUrl: string;
  apiKey: string;
}

/** A feed was incomplete, but the available bids can still be filtered and saved. */
export class PartialBidError extends Error {
  readonly items: BidItem[];

  constructor(items: BidItem[], cause: unknown) {
    super(cause instanceof Error ? cause.message : String(cause), { cause });
    this.items = items;
  }
}

export interface FetchBidsProgress {
  page: number;
  totalPages: number;
  fetched: number;
  totalCount: number;
}

async function fetchPage<TItem = BidItem>(
  config: BidClientConfig,
  path: string,
  params: URLSearchParams,
  pageNo: number,
  numOfRows: number,
  retryLeft = MAX_TIMEOUT_RETRIES,
): Promise<BidApiResponse<TItem>> {
  params.set("numOfRows", String(numOfRows));
  params.set("pageNo", String(pageNo));
  params.set("type", "json");
  const url = `${config.proxyUrl}${path}?${params.toString()}`;

  let text: string;
  try {
    const res = await fetch(url, {
      headers: { "x-api-key": config.apiKey },
      signal: AbortSignal.timeout(30_000),
    });
    if (!res.ok) {
      throw new Error(`[bid-client] HTTP ${res.status} ${res.statusText}`);
    }
    text = await res.text();
  } catch (err) {
    if (retryLeft > 0 && err instanceof Error && err.name === "TimeoutError") {
      console.warn(`[bid-client] timeout, retrying (${retryLeft} left)…`);
      return fetchPage<TItem>(config, path, params, pageNo, numOfRows, retryLeft - 1);
    }
    throw err;
  }

  // 프록시가 json 요청에도 XML 에러 봉투 반환하는 경우 처리
  if (text.trimStart().startsWith("<")) {
    throw new Error(`[bid-client] received XML response instead of JSON: ${text.slice(0, 200)}`);
  }

  const data = JSON.parse(text) as BidApiResponse<TItem>;

  if (data.response.header.resultCode !== "00") {
    throw new Error(
      `[bid-client] API error: ${data.response.header.resultCode} ${data.response.header.resultMsg}`,
    );
  }

  return data;
}

// The feed can encode counts as decimal strings. Compare them numerically across pages.
function parseTotalCount(raw: unknown): number | null {
  const count = typeof raw === "string" && /^\d+$/.test(raw) ? Number(raw) : raw;
  return typeof count === "number" && Number.isSafeInteger(count) && count >= 0 ? count : null;
}

function bidKey(no: string, ord: string): string {
  return `${no}\u0000${ord}`;
}

interface FeedPage<TItem> {
  page: number;
  totalPages: number;
  totalCount: number;
  items: TItem[];
}

/**
 * Every page of a KONEPS list endpoint. Page 0 carries no items: it is the preflight
 * (numOfRows=1) that reports totalCount. KONEPS answers an empty page with null or a string.
 */
async function* fetchPages<TItem>(
  config: BidClientConfig,
  path: string,
  query: Record<string, string>,
): AsyncGenerator<FeedPage<TItem>> {
  const params = new URLSearchParams(query);
  const preflight = await fetchPage(config, path, params, 1, 1);
  let totalCount = parseTotalCount(preflight.response.body.totalCount);
  if (totalCount === null) throw new Error("[bid-client] invalid totalCount");
  let totalPages = Math.ceil(totalCount / MAX_ROWS_PER_PAGE);
  yield { page: 0, totalPages, totalCount, items: [] };

  let fetched = 0;
  let firstEmptyPage: number | undefined;
  let incomplete = false;
  for (let page = 1; page <= totalPages; page++) {
    const data = await fetchPage<TItem>(config, path, params, page, MAX_ROWS_PER_PAGE);
    // A notice added after preflight can push the last result onto another page.
    const reported = parseTotalCount(data.response.body.totalCount);
    if (reported !== null && reported > totalCount) {
      totalCount = reported;
      totalPages = Math.ceil(totalCount / MAX_ROWS_PER_PAGE);
    }
    const raw = data.response.body.items;
    const items = !raw || typeof raw === "string" ? [] : raw;
    // A withdrawal can leave empty trailing pages. Later rows prove the gap was real.
    if (items.length === 0) firstEmptyPage ??= page;
    if (firstEmptyPage !== undefined && (items.length > 0 || fetched < (reported ?? totalCount))) {
      incomplete = true;
    }
    fetched += items.length;
    yield { page, totalPages, totalCount, items };
  }

  // Keep later pages even if KONEPS left a gap in the advertised range.
  if (incomplete) {
    throw new Error(
      `[bid-client] empty page ${firstEmptyPage} of ${path} (totalCount=${totalCount})`,
    );
  }
}

export function extractProposalRequestAttachment(
  item: BidAttachmentItem,
): ProposalRequestAttachment | null {
  for (let i = 1; i <= 10; i++) {
    const fileName = item[`ntceSpecFileNm${i}`]?.trim();
    const url = item[`ntceSpecDocUrl${i}`]?.trim();
    if (fileName?.includes(PROPOSAL_FILE_KEYWORD) && url) {
      return { fileName, url };
    }
  }
  return null;
}

async function fetchProposalRequestAttachments(
  config: BidClientConfig,
  startDt: string,
  endDt: string,
  attachments: Map<string, ProposalRequestAttachment>,
): Promise<void> {
  const pages = fetchPages<BidAttachmentItem>(
    config,
    "/BidPublicInfoService/getBidPblancListInfoServc",
    { inqryDiv: "1", inqryBgnDt: startDt, inqryEndDt: endDt },
  );

  for await (const { items } of pages) {
    for (const item of items) {
      const attachment = extractProposalRequestAttachment(item);
      if (attachment) attachments.set(bidKey(item.bidNtceNo, item.bidNtceOrd), attachment);
    }
  }
}

/**
 * 날짜창(YYYYMMDDHHmm 형식)의 입찰공고 전량 수집 후 반환.
 */
export async function fetchBids(
  config: BidClientConfig,
  startDt: string,
  endDt: string,
  onProgress?: (progress: FetchBidsProgress) => void | Promise<void>,
): Promise<BidItem[]> {
  const results: BidItem[] = [];
  const pages = fetchPages<BidItem>(config, "/PubDataOpnStdService/getDataSetOpnStdBidPblancInfo", {
    bidNtceBgnDt: startDt,
    bidNtceEndDt: endDt,
  });

  let failure: PartialBidError | undefined;
  try {
    for await (const { page, totalPages, totalCount, items } of pages) {
      results.push(...items);
      await onProgress?.({ page, totalPages, fetched: results.length, totalCount });
    }
  } catch (err) {
    if (results.length === 0) throw err;
    failure = new PartialBidError(results, err);
  }
  if (results.length === 0) return [];

  const attachments = new Map<string, ProposalRequestAttachment>();
  try {
    await fetchProposalRequestAttachments(config, startDt, endDt, attachments);
  } catch (err) {
    failure ??= new PartialBidError(results, err);
  }
  for (const item of results) {
    const attachment = attachments.get(bidKey(item.bidNtceNo, item.bidNtceOrd));
    if (!attachment) continue;
    item.proposalRequestFileNm = attachment.fileName;
    item.proposalRequestUrl = attachment.url;
  }

  if (failure) throw failure;
  return results;
}
