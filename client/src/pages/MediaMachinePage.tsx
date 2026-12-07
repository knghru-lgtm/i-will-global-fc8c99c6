import React, { useEffect, useState } from 'react';
import { api } from '../lib/api';

interface CampaignPost {
  id: string;
  platform: string;
  format: string;
  pillar: string;
  hook_archetype: string;
  hook_text: string;
  tracking_code: string;
  media_urls: string[] | string;
  permalink?: string;
  published_at?: string;
  predicted_virality_score: number;
  quality_gate_score: number;
  impressions: number;
  reach: number;
  likes: number;
  comments: number;
  shares: number;
  saves: number;
  video_avg_watch_pct: number;
  composite_conversion_score: number;
  leads_generated: number;
}

interface PlaybookRule {
  id: string;
  dimension: string;
  rule_text: string;
  win_rate_lift: number;
  sample_size: number;
  confidence: number;
}

interface DailySeniorAsset {
  id: string;
  created_date: string;
  ethnic_group: string;
  activity_scene: string;
  aspect_ratio: string;
  public_url: string;
  branded_public_url?: string;
  vision_score: number;
  slot_time_mst?: string;
  headline?: string;
}

export const MediaMachinePage: React.FC = () => {
  const [posts, setPosts] = useState<CampaignPost[]>([]);
  const [playbook, setPlaybook] = useState<PlaybookRule[]>([]);
  const [dailyAssets, setDailyAssets] = useState<DailySeniorAsset[]>([]);
  const [summary, setSummary] = useState({ totalPosts: 0, totalAttributedLeads: 0, activeRules: 0 });
  const [pillar, setPillar] = useState('medicare');
  const [format, setFormat] = useState<'editorial_image' | 'reel_video'>('editorial_image');
  const [loading, setLoading] = useState(true);
  const [publishing, setPublishing] = useState(false);
  const [harvesting, setHarvesting] = useState(false);
  const [generatingSeniors, setGeneratingSeniors] = useState(false);
  const [banner, setBanner] = useState('');

  const loadOverview = async () => {
    setLoading(true);
    try {
      const [data, seniorsData] = await Promise.all([
        api.get('/media-machine/overview'),
        api.get('/media/daily-seniors?limit=24').catch(() => ({ ok: false, assets: [] })),
      ]);
      if (data?.ok) {
        setPosts(data.posts || []);
        setPlaybook(data.playbook || []);
        setSummary(data.summary || { totalPosts: 0, totalAttributedLeads: 0, activeRules: 0 });
      }
      if (seniorsData?.ok) {
        setDailyAssets(seniorsData.assets || []);
      }
    } catch (err: any) {
      setBanner(`Unable to load Media Machine overview: ${err?.message || err}`);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadOverview();
  }, []);

  const handlePublishNow = async () => {
    setPublishing(true);
    setBanner('Generating creative brief, running Vision Quality Gate, rendering media, and publishing to Facebook & Instagram...');
    try {
      const res = await api.post('/media-machine/publish-now', { pillar, format });
      if (res?.ok) {
        const links = [
          res.facebook?.permalink ? `FB: ${res.facebook.permalink}` : null,
          res.instagram?.permalink ? `IG: ${res.instagram.permalink}` : null,
        ].filter(Boolean).join(' | ');
        setBanner(`Published "${res.headline}" (Critic ${res.criticScore}/100, Art Gate ${res.qualityScore}/10). ${links}`);
        await loadOverview();
      } else {
        setBanner(`Publish attempted with warnings: ${res?.facebook?.error || res?.instagram?.error || 'Check Meta credentials'}`);
      }
    } catch (err: any) {
      setBanner(`Publish failed: ${err?.message || err}`);
    } finally {
      setPublishing(false);
    }
  };

  const handleHarvest = async () => {
    setHarvesting(true);
    try {
      const res = await api.post('/media-machine/harvest', { runEvolution: false });
      setBanner(
        `Harvested ${res?.harvest?.checkedPosts || 0} posts (${res?.harvest?.repliedComments || 0} replies, ${res?.harvest?.leadsCreated || 0} hot leads) & polled ${res?.insights?.polled || 0} Meta Insights snapshots.`
      );
      await loadOverview();
    } catch (err: any) {
      setBanner(`Harvest error: ${err?.message || err}`);
    } finally {
      setHarvesting(false);
    }
  };

  const handleGenerateDailySeniors = async () => {
    setGeneratingSeniors(true);
    setBanner('Generating 4 brand-new 65+ multicultural editorial photos (3x 4:5 + 1x 9:16), running Gemini Vision Quality Gate (>= 8.8/10), compositing IWG overlays, and queuing for FB/IG...');
    try {
      const res = await api.post('/media/generate-daily-seniors', { forceRegenerate: true });
      if (res?.ok) {
        setBanner(`Generated & queued ${res.generatedCount || 4} fresh 65+ multicultural photos for ${res.dateMst}!`);
        await loadOverview();
      } else {
        setBanner(`Daily 65+ photo batch failed: ${res?.error || 'Unknown error'}`);
      }
    } catch (err: any) {
      setBanner(`Daily 65+ photo batch error: ${err?.message || err}`);
    } finally {
      setGeneratingSeniors(false);
    }
  };

  return (
    <div style={{ padding: '1.5rem', color: '#f8fafc', maxWidth: '1400px', margin: '0 auto' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '1rem', marginBottom: '1.5rem' }}>
        <div>
          <h1 style={{ margin: 0, fontSize: '1.65rem', fontWeight: 800, color: '#ffffff' }}>
            🎬 Media Machine &amp; Lead Attribution
          </h1>
          <p style={{ margin: '0.3rem 0 0', color: '#94a3b8', fontSize: '0.9rem' }}>
            Autonomous Gemini 2.5 Pro + Imagen 3 + Vindemiatrix Reels Engine → Facebook (@IWGIAHealthCareAgent) &amp; Instagram (@iwillglobal)
          </p>
        </div>
        <div style={{ display: 'flex', gap: '0.65rem', flexWrap: 'wrap', alignItems: 'center' }}>
          <select
            value={pillar}
            onChange={(e) => setPillar(e.target.value)}
            style={{ padding: '0.6rem 0.9rem', borderRadius: '8px', background: '#111c3a', border: '1px solid #2c3e75', color: '#fff', fontWeight: 600 }}
          >
            <option value="medicare">Medicare Advantage / Medigap / Part D</option>
            <option value="tax_free_retirement">Tax-Free Retirement (IUL &amp; Annuities)</option>
            <option value="family_legacy">Family Legacy &amp; Living Benefits</option>
            <option value="small_business">Small Business / Self-Employed Health</option>
            <option value="carrier_trust">104+ Carriers Fiduciary Trust</option>
          </select>
          <select
            value={format}
            onChange={(e) => setFormat(e.target.value as any)}
            style={{ padding: '0.6rem 0.9rem', borderRadius: '8px', background: '#111c3a', border: '1px solid #2c3e75', color: '#fff', fontWeight: 600 }}
          >
            <option value="editorial_image">4:5 Editorial Branded Graphic</option>
            <option value="reel_video">9:16 Vindemiatrix Video Reel</option>
          </select>
          <button
            type="button"
            disabled={publishing}
            onClick={handlePublishNow}
            style={{
              padding: '0.65rem 1.2rem',
              borderRadius: '8px',
              border: 'none',
              background: 'linear-gradient(135deg, #c8963e 0%, #f3cf7a 100%)',
              color: '#051039',
              fontWeight: 800,
              cursor: publishing ? 'wait' : 'pointer',
            }}
          >
            {publishing ? 'Rendering & Publishing...' : '🚀 Generate & Publish Viral Post Now'}
          </button>
          <button
            type="button"
            disabled={harvesting}
            onClick={handleHarvest}
            style={{
              padding: '0.65rem 1rem',
              borderRadius: '8px',
              border: '1px solid #38bdf8',
              background: 'rgba(2, 132, 199, 0.2)',
              color: '#7dd3fc',
              fontWeight: 700,
              cursor: harvesting ? 'wait' : 'pointer',
            }}
          >
            {harvesting ? 'Syncing...' : '🔄 Sync Insights & Harvest Leads'}
          </button>
        </div>
      </div>

      {banner && (
        <div style={{ padding: '0.85rem 1.1rem', borderRadius: '10px', background: 'rgba(200,150,62,0.16)', border: '1px solid #c8963e', color: '#fef3c7', marginBottom: '1.25rem', fontSize: '0.9rem' }}>
          {banner}
        </div>
      )}

      {/* KPI Strip */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(210px, 1fr))', gap: '1rem', marginBottom: '1.5rem' }}>
        {[
          { label: 'Published Campaigns', val: summary.totalPosts, color: '#ffd88a' },
          { label: 'Attributed Social Leads', val: summary.totalAttributedLeads, color: '#34d399' },
          { label: 'Active AI Playbook Rules', val: summary.activeRules, color: '#38bdf8' },
          { label: 'Daily Schedule (MST)', val: '5x / Day', color: '#c084fc' },
        ].map((k) => (
          <div key={k.label} style={{ background: '#111c3a', border: '1px solid #243566', borderRadius: '12px', padding: '1.1rem' }}>
            <div style={{ fontSize: '0.78rem', color: '#94a3b8', textTransform: 'uppercase', letterSpacing: '0.06em', fontWeight: 700 }}>{k.label}</div>
            <div style={{ fontSize: '1.75rem', fontWeight: 900, color: k.color, marginTop: '0.35rem' }}>{k.val}</div>
          </div>
        ))}
      </div>

      {/* Active AI-Learned Playbook Rules */}
      <div style={{ background: '#111c3a', border: '1px solid #243566', borderRadius: '14px', padding: '1.25rem', marginBottom: '1.5rem' }}>
        <h2 style={{ margin: '0 0 0.85rem', fontSize: '1.1rem', fontWeight: 800, color: '#ffd88a' }}>
          🧠 Active AI-Learned Winning Playbook (80/20 Thompson-Sampling)
        </h2>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))', gap: '0.85rem' }}>
          {playbook.map((r) => (
            <div key={r.id} style={{ background: '#0b1430', border: '1px solid #1e3163', borderRadius: '10px', padding: '0.9rem' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '0.4rem' }}>
                <span style={{ fontSize: '0.72rem', fontWeight: 800, textTransform: 'uppercase', color: '#38bdf8' }}>{r.dimension}</span>
                <span style={{ fontSize: '0.75rem', fontWeight: 800, color: '#34d399' }}>+{Math.round((Number(r.win_rate_lift) - 1) * 100)}% Lift • {Math.round(Number(r.confidence) * 100)}% Conf</span>
              </div>
              <div style={{ fontSize: '0.86rem', color: '#e2e8f0', lineHeight: 1.45 }}>{r.rule_text}</div>
            </div>
          ))}
        </div>
      </div>

      {/* Daily 65+ Multicultural Photo Studio Gallery */}
      <div style={{ background: '#111c3a', border: '1px solid #243566', borderRadius: '14px', padding: '1.25rem', marginBottom: '1.5rem' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.75rem', marginBottom: '1rem' }}>
          <div>
            <h2 style={{ margin: 0, fontSize: '1.1rem', fontWeight: 800, color: '#ffd88a' }}>
              📸 Daily 65+ Multicultural Photo Studio (6:00 AM MST Auto-Feeder)
            </h2>
            <p style={{ margin: '0.25rem 0 0', fontSize: '0.82rem', color: '#94a3b8' }}>
              Generates 4 fresh Vision-gated (&gt;= 8.8/10) editorial photos daily across 9 communities &amp; 32 activities (3x 4:5 Feed + 1x 9:16 Reel)
            </p>
          </div>
          <button
            type="button"
            disabled={generatingSeniors}
            onClick={handleGenerateDailySeniors}
            style={{
              padding: '0.6rem 1.05rem',
              borderRadius: '8px',
              border: '1px solid #c8963e',
              background: 'rgba(200, 150, 62, 0.22)',
              color: '#fef3c7',
              fontWeight: 800,
              cursor: generatingSeniors ? 'wait' : 'pointer',
            }}
          >
            {generatingSeniors ? 'Generating 4 Photos...' : '✨ Generate 4-Photo Batch Now'}
          </button>
        </div>
        {dailyAssets.length === 0 ? (
          <div style={{ color: '#94a3b8', fontSize: '0.88rem' }}>
            No daily 65+ batches generated yet. Click "Generate 4-Photo Batch Now" or wait for the 6:00 AM MST automatic run.
          </div>
        ) : (
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(250px, 1fr))', gap: '0.9rem' }}>
            {dailyAssets.map((a) => (
              <div key={a.id} style={{ background: '#0b1430', border: '1px solid #1e3163', borderRadius: '10px', overflow: 'hidden', display: 'flex', flexDirection: 'column' }}>
                <img
                  src={a.branded_public_url || a.public_url}
                  alt={a.activity_scene}
                  style={{ width: '100%', height: '210px', objectFit: 'cover' }}
                />
                <div style={{ padding: '0.75rem', display: 'flex', flexDirection: 'column', gap: '0.35rem', flex: 1 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.72rem', fontWeight: 800 }}>
                    <span style={{ color: '#38bdf8' }}>{a.aspect_ratio} • {a.slot_time_mst || a.created_date}</span>
                    <span style={{ color: '#34d399' }}>Vision {Number(a.vision_score || 9).toFixed(1)}/10</span>
                  </div>
                  <div style={{ fontWeight: 800, fontSize: '0.86rem', color: '#fff' }}>{a.ethnic_group}</div>
                  <div style={{ fontSize: '0.78rem', color: '#cbd5e1', lineHeight: 1.35 }}>{a.activity_scene}</div>
                  <div style={{ display: 'flex', gap: '0.65rem', marginTop: 'auto', paddingTop: '0.45rem', fontSize: '0.75rem' }}>
                    {a.branded_public_url && (
                      <a href={a.branded_public_url} target="_blank" rel="noreferrer" style={{ color: '#ffd88a', fontWeight: 700 }}>Branded ↗</a>
                    )}
                    <a href={a.public_url} target="_blank" rel="noreferrer" style={{ color: '#7dd3fc', fontWeight: 700 }}>Clean Master ↗</a>
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Live Gallery of Published Posts */}
      <div style={{ background: '#111c3a', border: '1px solid #243566', borderRadius: '14px', padding: '1.25rem' }}>
        <h2 style={{ margin: '0 0 1rem', fontSize: '1.1rem', fontWeight: 800, color: '#ffffff' }}>
          📡 Published Viral Posts &amp; Live Lead Attribution
        </h2>
        {loading ? (
          <div style={{ color: '#94a3b8', padding: '1rem' }}>Loading live campaign attribution...</div>
        ) : posts.length === 0 ? (
          <div style={{ color: '#94a3b8', padding: '1rem' }}>No attributed campaigns recorded yet. Click "Generate &amp; Publish Viral Post Now" to launch your first closed-loop campaign!</div>
        ) : (
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(310px, 1fr))', gap: '1rem' }}>
            {posts.map((p) => {
              const mediaList = Array.isArray(p.media_urls) ? p.media_urls : [];
              const thumb = mediaList[0] || '';
              return (
                <div key={p.id} style={{ background: '#0b1430', border: '1px solid #243566', borderRadius: '12px', overflow: 'hidden', display: 'flex', flexDirection: 'column' }}>
                  {thumb && !thumb.endsWith('.mp4') && (
                    <img src={thumb} alt={p.hook_text} style={{ width: '100%', height: '180px', objectFit: 'cover' }} />
                  )}
                  <div style={{ padding: '1rem', flex: 1, display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.72rem', fontWeight: 800, textTransform: 'uppercase' }}>
                      <span style={{ color: p.platform === 'instagram' ? '#f472b6' : '#60a5fa' }}>{p.platform} • {p.format}</span>
                      <span style={{ color: '#ffd88a' }}>Critic {Math.round(p.predicted_virality_score)}/100</span>
                    </div>
                    <div style={{ fontWeight: 800, fontSize: '0.96rem', color: '#ffffff' }}>{p.hook_text}</div>
                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: '0.35rem', fontSize: '0.75rem', background: '#060c22', padding: '0.5rem', borderRadius: '8px', textAlign: 'center' }}>
                      <div><div style={{ color: '#94a3b8' }}>Reach</div><strong>{p.reach || p.impressions}</strong></div>
                      <div><div style={{ color: '#94a3b8' }}>Saves</div><strong>{p.saves}</strong></div>
                      <div><div style={{ color: '#94a3b8' }}>Shares</div><strong>{p.shares}</strong></div>
                      <div><div style={{ color: '#34d399' }}>Leads</div><strong style={{ color: '#34d399' }}>{p.leads_generated}</strong></div>
                    </div>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: 'auto', paddingTop: '0.5rem', fontSize: '0.78rem' }}>
                      <a href={`/go/${p.tracking_code}`} target="_blank" rel="noreferrer" style={{ color: '#38bdf8' }}>/go/{p.tracking_code}</a>
                      {p.permalink && (
                        <a href={p.permalink} target="_blank" rel="noreferrer" style={{ color: '#ffd88a', fontWeight: 700 }}>View Live Post ↗</a>
                      )}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
};
