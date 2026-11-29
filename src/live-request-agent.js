const LIVE_REQUEST_STATUSES = ['pending_admin', 'approved', 'rejected', 'duplicate'];

const PLATFORM_RULES = [
  { key: 'youtube', test: (hostname) => hostname.includes('youtube.com') || hostname.includes('youtu.be') },
  { key: 'anghami', test: (hostname) => hostname.includes('anghami.com') },
  { key: 'spotify', test: (hostname) => hostname.includes('spotify.com') },
  { key: 'instagram', test: (hostname) => hostname.includes('instagram.com') },
  { key: 'facebook', test: (hostname) => hostname.includes('facebook.com') || hostname.includes('fb.watch') },
  { key: 'tiktok', test: (hostname) => hostname.includes('tiktok.com') },
];

function normalizeTrackText(value) {
  return (value || '')
    .toLowerCase()
    .replace(/\[[^\]]*\]/g, ' ')
    .replace(/\([^)]*\)/g, ' ')
    .replace(/official|video|audio|lyrics|lyric|hd|4k|visualizer|music/gi, ' ')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function extractUrlsFromText(text) {
  return Array.from((text || '').matchAll(/https?:\/\/[^\s]+/g), (match) => match[0]);
}

function detectPlatformFromUrl(value) {
  try {
    const hostname = new URL(value).hostname.toLowerCase();
    return PLATFORM_RULES.find((rule) => rule.test(hostname))?.key || 'link';
  } catch {
    return 'manual';
  }
}

function stripUrls(text) {
  return (text || '').replace(/https?:\/\/[^\s]+/g, ' ').replace(/\s+/g, ' ').trim();
}

function cleanTrackText(value) {
  return (value || '')
    .replace(/\s+/g, ' ')
    .replace(/\s*[-|/]\s*(official|video|audio|lyrics).*$/i, '')
    .trim();
}

function cleanOptionalText(value) {
  return cleanTrackText(value || '');
}

function normalizeListText(value) {
  if (Array.isArray(value)) {
    return value.map((entry) => cleanTrackText(entry || '')).filter(Boolean).join(', ');
  }

  return cleanTrackText(value || '');
}

function inferTrackArtistFromTitle(rawTitle) {
  const cleanedTitle = cleanTrackText(rawTitle);

  if (!cleanedTitle) {
    return { track: '', artist: '' };
  }

  const dashParts = cleanedTitle.split(/\s[-–]\s/);

  if (dashParts.length >= 2) {
    return {
      artist: dashParts[0].trim(),
      track: dashParts.slice(1).join(' - ').trim(),
    };
  }

  return {
    track: cleanedTitle,
    artist: '',
  };
}

async function fetchJson(url) {
  const response = await fetch(url, {
    headers: {
      Accept: 'application/json,text/plain;q=0.9,*/*;q=0.8',
      'User-Agent': 'KhalilNahhatLiveRequestAgent/1.0',
    },
  });

  if (!response.ok) {
    throw new Error(`Metadata request failed with status ${response.status}.`);
  }

  return response.json();
}

async function fetchText(url) {
  const response = await fetch(url, {
    headers: {
      Accept: 'text/html,application/xhtml+xml',
      'User-Agent': 'KhalilNahhatLiveRequestAgent/1.0',
    },
  });

  if (!response.ok) {
    throw new Error(`HTML request failed with status ${response.status}.`);
  }

  return response.text();
}

async function fetchOEmbedMetadata(url, platform) {
  const encodedUrl = encodeURIComponent(url);

  if (platform === 'youtube') {
    return fetchJson(`https://www.youtube.com/oembed?url=${encodedUrl}&format=json`);
  }

  if (platform === 'spotify') {
    return fetchJson(`https://open.spotify.com/oembed?url=${encodedUrl}`);
  }

  if (platform === 'tiktok') {
    return fetchJson(`https://www.tiktok.com/oembed?url=${encodedUrl}`);
  }

  return null;
}

function extractTitleFromHtml(html) {
  const titleMatch = html.match(/<title[^>]*>([^<]+)<\/title>/i);
  return cleanTrackText(titleMatch?.[1] || '');
}

async function fetchLinkMetadata(url) {
  const sourcePlatform = detectPlatformFromUrl(url);
  let title = '';
  let artist = '';
  let thumbnailUrl = '';

  try {
    const oEmbed = await fetchOEmbedMetadata(url, sourcePlatform);
    if (oEmbed) {
      title = cleanTrackText(oEmbed.title || '');
      artist = cleanTrackText(oEmbed.author_name || '');
      thumbnailUrl = oEmbed.thumbnail_url || '';
    }
  } catch {
    // Ignore metadata failures and fall back to HTML title parsing below.
  }

  if (!title) {
    try {
      const html = await fetchText(url);
      title = extractTitleFromHtml(html);
    } catch {
      // Fall back to user-provided text when the remote page cannot be read.
    }
  }

  const inferred = inferTrackArtistFromTitle(title);

  return {
    sourcePlatform,
    sourceUrl: url,
    title,
    artist: artist || inferred.artist,
    track: inferred.track || title,
    thumbnailUrl,
  };
}

function mergeAnalysisMetadata({
  overrideMetadata,
  linkMetadata,
  inferredFromMessage,
  primaryUrl,
}) {
  const mergedTrack =
    cleanOptionalText(overrideMetadata.track) ||
    cleanOptionalText(linkMetadata?.track) ||
    cleanOptionalText(inferredFromMessage.track);
  const mergedArtist =
    cleanOptionalText(overrideMetadata.artist) ||
    cleanOptionalText(linkMetadata?.artist) ||
    cleanOptionalText(inferredFromMessage.artist);
  const mergedGenre =
    cleanOptionalText(overrideMetadata.genre) ||
    cleanOptionalText(overrideMetadata.genres);
  const mergedLanguage =
    cleanOptionalText(overrideMetadata.language);
  const mergedDuration =
    cleanOptionalText(overrideMetadata.duration);

  const sourceNotes = [];

  if (Array.isArray(overrideMetadata.analysisSources)) {
    sourceNotes.push(
      ...overrideMetadata.analysisSources
        .map((entry) => cleanOptionalText(entry))
        .filter(Boolean),
    );
  }

  if (linkMetadata?.track || linkMetadata?.artist) {
    sourceNotes.push('link metadata');
  }

  if (!sourceNotes.length) {
    sourceNotes.push('message text');
  }

  return {
    requesterName: overrideMetadata.requesterName || 'Audience',
    track: mergedTrack,
    artist: mergedArtist,
    duration: mergedDuration,
    genre: mergedGenre,
    genres: cleanOptionalText(overrideMetadata.genres) || mergedGenre,
    subgenres: cleanOptionalText(overrideMetadata.subgenres) || '',
    language: mergedLanguage,
    musicMoods: cleanOptionalText(overrideMetadata.musicMoods) || '',
    instruments: cleanOptionalText(overrideMetadata.instruments) || '',
    bpm: cleanOptionalText(overrideMetadata.bpm) || '',
    musicalKey: cleanOptionalText(overrideMetadata.musicalKey) || '',
    vocals: cleanOptionalText(overrideMetadata.vocals) || '',
    mood: '',
    energy: cleanOptionalText(overrideMetadata.energy) || '',
    beat:
      cleanOptionalText(overrideMetadata.beat) ||
      cleanOptionalText(overrideMetadata.bpm),
    themes: '',
    explicit: cleanOptionalText(overrideMetadata.explicit) || '',
    sourcePlatform:
      overrideMetadata.sourcePlatform ||
      linkMetadata?.sourcePlatform ||
      (primaryUrl ? detectPlatformFromUrl(primaryUrl) : 'manual'),
    sourceUrl: primaryUrl,
    thumbnailUrl: overrideMetadata.thumbnailUrl || linkMetadata?.thumbnailUrl || '',
    analysisSources: [...new Set(sourceNotes)],
  };
}

async function analyzeLiveRequest(message, overrideMetadata = {}) {
  const urls = extractUrlsFromText(message);
  const primaryUrl = overrideMetadata.sourceUrl || urls[0] || '';
  const linkMetadata = primaryUrl ? await fetchLinkMetadata(primaryUrl) : null;
  const plainText = stripUrls(message);
  const inferredFromMessage = inferTrackArtistFromTitle(plainText);

  const metadata = mergeAnalysisMetadata({
    overrideMetadata,
    linkMetadata,
    inferredFromMessage,
    primaryUrl,
  });

  const analysisSourcesLabel = metadata.analysisSources.join(' + ');
  const fitDescriptors = [metadata.genres || metadata.genre, metadata.language, metadata.musicMoods || metadata.mood, metadata.energy]
    .filter(Boolean)
    .join(' / ');

  return {metadata,linkMetadata,summary:`Song identified from ${analysisSourcesLabel}. Ready for Khalil to review.`};
}

module.exports={LIVE_REQUEST_STATUSES,analyzeLiveRequest,normalizeTrackText};
