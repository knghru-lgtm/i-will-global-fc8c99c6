/**
 * I WILL GLOBAL INSURANCE & FINANCIAL SERVICES (IWG)
 * MASTER AUTONOMOUS SOCIAL MEDIA & LEAD-CAPTURE ENGINE
 * Type Definitions & Data Schemas
 */

export type ProductPillar =
  | 'medicare'
  | 'health_plans'
  | 'long_term_care'
  | 'wealth_accumulation';

export type SlotTimeMst =
  | '7:30 AM MST'
  | '11:30 AM MST'
  | '3:00 PM MST'
  | '6:30 PM MST'
  | '8:00 PM MST';

export type PostFormat =
  | 'short_form_video'
  | 'clarity_carousel'
  | 'client_win_story'
  | 'evening_check_in'
  | 'rapid_faq_prompt';

export interface VisualScene {
  timestamp: string; // e.g. "0:00 - 0:03"
  scene_description: string;
  on_screen_text: string;
  spoken_voiceover: string;
}

export interface FacebookPayload {
  story_copy: string;
  first_comment_link: string;
  phone_cta: string;
}

export interface InstagramPayload {
  caption: string;
  burned_in_captions_preview: string[];
  comment_trigger_keyword: string;
  hashtags: string[];
}

export interface YouTubePayload {
  title: string;
  description: string;
  pinned_comment: string;
  tags: string[];
}

export interface SocialPostPayload {
  id: string;
  date_mst: string;
  slot_time_mst: SlotTimeMst;
  product_pillar: ProductPillar;
  format: PostFormat;
  scroll_stopping_hook: string;
  video_script_and_visual_scenes?: VisualScene[];
  image_or_carousel_prompt?: string | string[];
  facebook_copy: FacebookPayload;
  instagram_caption: InstagramPayload;
  youtube_title_and_description: YouTubePayload;
  cms_compliance_check_passed: boolean;
  cms_disclaimer_included: boolean;
  crm_cta_tracking_tag: string;
  status: 'draft' | 'scheduled' | 'published' | 'optimized';
  performance?: {
    thumb_stop_rate_pct?: number;
    avg_watch_pct?: number;
    shares?: number;
    comments?: number;
    inbound_calls?: number;
    booked_appointments?: number;
  };
}

export interface DailySocialBatch {
  date_mst: string;
  generated_at_iso: string;
  total_posts: number;
  compliance_verified: boolean;
  posts: SocialPostPayload[];
}

export interface SocialPerformanceAudit {
  audit_date_mst: string;
  timestamp_iso: string;
  analyzed_posts_count: number;
  overall_avg_watch_pct: number;
  overall_thumb_stop_pct: number;
  total_inbound_calls_attributed: number;
  retired_hooks: string[];
  scaled_winning_angles: string[];
  recommendations: string[];
}
