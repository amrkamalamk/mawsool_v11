
/**
 * Vercel Serverless Function
 * Securely proxies call recordings from Genesys Cloud UAE to the frontend.
 */
export default async function handler(req, res) {
  const { id } = req.query; // Conversation ID (from the filename [id].js)
  const token = process.env.GENESYS_ACCESS_TOKEN;
  const region = 'mec1.pure.cloud'; // UAE Region for horizonscope-cx2

  // 1. Validate environment
  if (!token || token === 'undefined' || token.trim() === '') {
    console.error('GENESYS_ACCESS_TOKEN is not set in Vercel Environment Variables.');
    return res.status(500).json({ 
      error: 'Backend Configuration Error', 
      message: 'GENESYS_ACCESS_TOKEN is missing. Please set it in Vercel Project Settings.' 
    });
  }

  if (!id) {
    return res.status(400).json({ error: 'Bad Request', message: 'Conversation ID is required.' });
  }

  try {
    // 2. Fetch recording metadata
    const listUrl = `https://api.${region}/api/v2/conversations/${id}/recordings`;
    const listRes = await fetch(listUrl, {
      headers: { 
        'Authorization': `Bearer ${token}`, 
        'Accept': 'application/json' 
      }
    });

    if (!listRes.ok) {
      const status = listRes.status;
      if (status === 401) {
        return res.status(401).json({ error: 'Unauthorized', message: 'Genesys token has expired or is invalid.' });
      }
      if (status === 404) {
        return res.status(404).json({ error: 'Not Found', message: 'No recordings found for this interaction.' });
      }
      const errText = await listRes.text();
      return res.status(status).json({ error: 'Genesys API Error', message: errText });
    }

    const recordings = await listRes.json();
    if (!recordings || recordings.length === 0) {
      return res.status(404).json({ error: 'Not Found', message: 'Interaction has no available recordings.' });
    }

    // 3. Find playable recording
    const recording = recordings.find(r => r.fileState !== 'DELETED') || recordings[0];
    if (recording.fileState === 'DELETED') {
      return res.status(410).json({ error: 'Gone', message: 'The recording has been deleted from Genesys Cloud storage.' });
    }

    // 4. Request signed MP3 URL
    const mediaUrl = `https://api.${region}/api/v2/conversations/${id}/recordings/${recording.id}?format=MP3`;
    const mediaRes = await fetch(mediaUrl, {
      headers: { 
        'Authorization': `Bearer ${token}`, 
        'Accept': 'application/json' 
      }
    });

    if (!mediaRes.ok) {
      return res.status(mediaRes.status).json({ error: 'Media Request Failed', message: 'Could not generate a playback URI.' });
    }

    const mediaData = await mediaRes.json();
    const finalMediaUri = mediaData.mediaUri || (mediaData.mediaUris && mediaData.mediaUris.web ? mediaData.mediaUris.web.uri : null);

    if (!finalMediaUri) {
      // Sometimes Genesys returns a 202 if the recording is still being transcoded
      if (mediaRes.status === 202) {
        return res.status(202).json({ error: 'Accepted', message: 'Recording is being prepared. Please try again in a few seconds.' });
      }
      return res.status(404).json({ error: 'Not Found', message: 'Genesys did not provide a media URI.' });
    }

    // 5. Stream the audio from Genesys storage (S3) to client
    const audioRes = await fetch(finalMediaUri);
    if (!audioRes.ok) {
      return res.status(audioRes.status).json({ error: 'Stream Error', message: 'Failed to fetch audio from cloud storage.' });
    }

    const contentType = audioRes.headers.get('content-type') || 'audio/mpeg';
    const contentLength = audioRes.headers.get('content-length');

    // Headers for standard HTML5 <audio> playback
    res.setHeader('Content-Type', contentType);
    if (contentLength) res.setHeader('Content-Length', contentLength);
    res.setHeader('Cache-Control', 'private, max-age=3600');
    res.setHeader('Accept-Ranges', 'bytes');

    // Convert to buffer and send
    const arrayBuffer = await audioRes.arrayBuffer();
    return res.status(200).send(Buffer.from(arrayBuffer));

  } catch (err) {
    console.error('Recording Proxy Crash:', err);
    return res.status(500).json({ 
      error: 'Internal Server Error', 
      message: err.message || 'An unexpected error occurred in the recording proxy.' 
    });
  }
}
