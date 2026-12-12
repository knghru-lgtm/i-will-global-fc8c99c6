-- IWG CRM schema (PostgreSQL). Date-only fields are ISO 'YYYY-MM-DD' text to avoid timezone drift.

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  email TEXT UNIQUE NOT NULL,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('admin','manager','licensed_agent','scheduler')),
  title TEXT,
  phone TEXT,
  npn TEXT,
  states JSONB NOT NULL DEFAULT '[]',
  avatar_color TEXT,
  active BOOLEAN NOT NULL DEFAULT TRUE,
  google_email TEXT,
  google_tokens JSONB,
  google_meet_url TEXT,
  daily_call_goal INT NOT NULL DEFAULT 80,
  caller_id_name TEXT DEFAULT 'Medicare Helpline by IWG',
  cnam TEXT DEFAULT 'MEDICARE BY IWG',
  spam_status TEXT DEFAULT 'Whitelisted',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS agent_credentials (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('license','appointment','certification')),
  name TEXT NOT NULL,            -- state code, carrier name, or 'AHIP'
  number TEXT,
  plan_year INT,
  status TEXT NOT NULL DEFAULT 'Active',
  ready_to_sell BOOLEAN NOT NULL DEFAULT FALSE,
  expires_on TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS carriers (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  lines JSONB NOT NULL DEFAULT '[]',
  portal_url TEXT,
  agent_phone TEXT,
  color TEXT
);

CREATE TABLE IF NOT EXISTS campaigns (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  type TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'Active',
  start_date TEXT,
  end_date TEXT,
  budget DOUBLE PRECISION DEFAULT 0,
  description TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS leads (
  id TEXT PRIMARY KEY,
  first_name TEXT NOT NULL,
  last_name TEXT NOT NULL,
  phone TEXT,
  email TEXT,
  dob TEXT,
  address TEXT,
  city TEXT,
  state TEXT DEFAULT 'AZ',
  zip TEXT,
  county TEXT,
  source TEXT,
  campaign_id TEXT REFERENCES campaigns(id) ON DELETE SET NULL,
  status TEXT NOT NULL DEFAULT 'New',
  medicare_status TEXT,
  current_coverage TEXT,
  interest TEXT,
  owner_id TEXT REFERENCES users(id) ON DELETE SET NULL,          -- scheduler or agent working the lead
  assigned_agent_id TEXT REFERENCES users(id) ON DELETE SET NULL, -- licensed agent for appointments
  score INT DEFAULT 0,
  score_reason TEXT,
  tcpa_consent BOOLEAN NOT NULL DEFAULT FALSE,
  consent_at TIMESTAMPTZ,
  dnc BOOLEAN NOT NULL DEFAULT FALSE,
  phone_invalid BOOLEAN NOT NULL DEFAULT FALSE,
  attempts INT NOT NULL DEFAULT 0,
  last_disposition TEXT,
  last_contacted_at TIMESTAMPTZ,
  next_callback_at TIMESTAMPTZ,
  converted_client_id TEXT,
  notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS clients (
  id TEXT PRIMARY KEY,
  first_name TEXT NOT NULL,
  last_name TEXT NOT NULL,
  phone TEXT,
  email TEXT,
  dob TEXT,
  gender TEXT,
  address TEXT,
  city TEXT,
  state TEXT DEFAULT 'AZ',
  zip TEXT,
  county TEXT,
  household TEXT,
  mbi_last4 TEXT,
  part_a_date TEXT,
  part_b_date TEXT,
  medicaid_level TEXT,
  lis BOOLEAN DEFAULT FALSE,
  status TEXT NOT NULL DEFAULT 'Active',
  owner_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  lead_id TEXT,
  source TEXT,
  dnc BOOLEAN NOT NULL DEFAULT FALSE,
  tcpa_consent BOOLEAN NOT NULL DEFAULT FALSE,
  last_review_date TEXT,
  notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS health_items (
  id TEXT PRIMARY KEY,
  client_id TEXT NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('medication','doctor','pharmacy')),
  name TEXT NOT NULL,
  detail TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS opportunities (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  client_id TEXT REFERENCES clients(id) ON DELETE CASCADE,
  lead_id TEXT,
  owner_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  stage TEXT NOT NULL DEFAULT 'New Lead',
  plan_type TEXT,
  carrier TEXT,
  expected_commission DOUBLE PRECISION DEFAULT 0,
  probability INT DEFAULT 10,
  enrollment_period TEXT,
  sep_reason TEXT,
  effective_date TEXT,
  close_date TEXT,
  lost_reason TEXT,
  stage_changed_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS policies (
  id TEXT PRIMARY KEY,
  client_id TEXT NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  opportunity_id TEXT,
  agent_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  carrier TEXT NOT NULL,
  plan_name TEXT NOT NULL,
  plan_type TEXT NOT NULL,
  plan_id TEXT,
  policy_number TEXT,
  status TEXT NOT NULL DEFAULT 'Pending',
  effective_date TEXT,
  term_date TEXT,
  premium DOUBLE PRECISION DEFAULT 0,
  submitted_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS commissions (
  id TEXT PRIMARY KEY,
  policy_id TEXT REFERENCES policies(id) ON DELETE CASCADE,
  agent_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  carrier TEXT,
  type TEXT NOT NULL DEFAULT 'Initial',
  period TEXT,
  expected_amount DOUBLE PRECISION DEFAULT 0,
  paid_amount DOUBLE PRECISION DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'Expected',
  paid_date TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS soas (
  id TEXT PRIMARY KEY,
  token TEXT UNIQUE NOT NULL,
  lead_id TEXT,
  client_id TEXT,
  agent_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  beneficiary_name TEXT,
  products JSONB NOT NULL DEFAULT '[]',
  method TEXT NOT NULL DEFAULT 'E-sign',
  status TEXT NOT NULL DEFAULT 'Sent',
  appointment_at TIMESTAMPTZ,
  sent_at TIMESTAMPTZ DEFAULT now(),
  signed_at TIMESTAMPTZ,
  signer_name TEXT,
  signer_ip TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS dispositions (
  id TEXT PRIMARY KEY,
  label TEXT NOT NULL,
  category TEXT NOT NULL,
  color TEXT,
  icon TEXT,
  automation JSONB NOT NULL DEFAULT '{}',
  licensed_only BOOLEAN NOT NULL DEFAULT FALSE,
  sort INT NOT NULL DEFAULT 0,
  active BOOLEAN NOT NULL DEFAULT TRUE
);

-- Unified timeline: calls, emails, tasks, events (appointments), notes, chats, system events
CREATE TABLE IF NOT EXISTS activities (
  id TEXT PRIMARY KEY,
  type TEXT NOT NULL,
  subject TEXT,
  body TEXT,
  related_type TEXT,
  related_id TEXT,
  user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  assigned_to TEXT REFERENCES users(id) ON DELETE SET NULL,
  status TEXT,
  priority TEXT,
  due_at TIMESTAMPTZ,
  end_at TIMESTAMPTZ,
  completed BOOLEAN NOT NULL DEFAULT FALSE,
  direction TEXT,
  phone TEXT,
  duration_sec INT,
  disposition_id TEXT,
  disposition TEXT,
  provider TEXT,
  ai_summary TEXT,
  meta JSONB NOT NULL DEFAULT '{}',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS email_templates (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  category TEXT,
  subject TEXT NOT NULL,
  body TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS conversations (
  id TEXT PRIMARY KEY,
  visitor_token TEXT NOT NULL,
  visitor_name TEXT,
  visitor_email TEXT,
  visitor_phone TEXT,
  visitor_zip TEXT,
  channel TEXT NOT NULL DEFAULT 'web',
  status TEXT NOT NULL DEFAULT 'ai',
  consent BOOLEAN NOT NULL DEFAULT FALSE,
  lead_id TEXT,
  assigned_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  intake JSONB NOT NULL DEFAULT '{}',
  summary TEXT,
  unread INT NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS messages (
  id TEXT PRIMARY KEY,
  conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  sender TEXT NOT NULL CHECK (sender IN ('visitor','ai','agent','system')),
  user_id TEXT,
  body TEXT NOT NULL,
  meta JSONB NOT NULL DEFAULT '{}',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS feed_posts (
  id TEXT PRIMARY KEY,
  related_type TEXT,
  related_id TEXT,
  user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  body TEXT NOT NULL,
  mentions JSONB NOT NULL DEFAULT '[]',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS notifications (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  body TEXT,
  link TEXT,
  read BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS audit_log (
  id TEXT PRIMARY KEY,
  user_id TEXT,
  action TEXT NOT NULL,
  entity TEXT,
  entity_id TEXT,
  details JSONB NOT NULL DEFAULT '{}',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS caller_id_registry (
  id TEXT PRIMARY KEY,
  phone_number TEXT NOT NULL UNIQUE,
  user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  assigned_name TEXT NOT NULL,
  role TEXT NOT NULL,
  display_name TEXT NOT NULL DEFAULT 'Medicare Helpline by IWG',
  cnam TEXT NOT NULL DEFAULT 'MEDICARE BY IWG',
  carrier TEXT NOT NULL DEFAULT 'Google Voice / Bandwidth.com',
  free_caller_registry_status TEXT NOT NULL DEFAULT 'Whitelisted',
  hiya_status TEXT NOT NULL DEFAULT 'Clean (0% Spam Risk)',
  first_orion_status TEXT NOT NULL DEFAULT 'Verified Business',
  tns_status TEXT NOT NULL DEFAULT 'Approved Caller',
  stir_shaken_status TEXT NOT NULL DEFAULT 'A-Attestation (Verified)',
  call_reason TEXT NOT NULL DEFAULT 'Medicare Consultations & Annual Plan Reviews',
  last_verified_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS telephony_config (
  id TEXT PRIMARY KEY,
  provider TEXT NOT NULL DEFAULT 'google_voice',
  enabled BOOLEAN NOT NULL DEFAULT TRUE,
  account_sid TEXT,
  auth_token TEXT,
  caller_id TEXT DEFAULT '+14803319455',
  caller_name TEXT DEFAULT 'Medicare Helpline by IWG',
  cnam TEXT DEFAULT 'MEDICARE BY IWG',
  stir_shaken_level TEXT DEFAULT 'A',
  branded_calling_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  google_voice_line TEXT DEFAULT '+14803319455',
  connection_id TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Generic key/value settings store (Google Voice encrypted cookie vault, dialer lease, feature flags)
CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value JSONB NOT NULL DEFAULT '{}'::jsonb,
  updated_at TIMESTAMPTZ DEFAULT now()
);

-- High-Performance 5M+ Record Indexes
CREATE INDEX IF NOT EXISTS idx_leads_owner ON leads(owner_id);
CREATE INDEX IF NOT EXISTS idx_leads_status ON leads(status);
CREATE INDEX IF NOT EXISTS idx_leads_phone ON leads(phone);
CREATE INDEX IF NOT EXISTS idx_leads_status_created ON leads(status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_leads_email ON leads(email);
CREATE INDEX IF NOT EXISTS idx_clients_owner ON clients(owner_id);
CREATE INDEX IF NOT EXISTS idx_clients_phone ON clients(phone);
CREATE INDEX IF NOT EXISTS idx_clients_email ON clients(email);
CREATE INDEX IF NOT EXISTS idx_opps_owner ON opportunities(owner_id);
CREATE INDEX IF NOT EXISTS idx_policies_client ON policies(client_id);
CREATE INDEX IF NOT EXISTS idx_acts_related ON activities(related_type, related_id);
CREATE INDEX IF NOT EXISTS idx_acts_user ON activities(user_id, created_at);
CREATE INDEX IF NOT EXISTS idx_acts_type ON activities(type, created_at);
CREATE INDEX IF NOT EXISTS idx_acts_phone ON activities(phone);
CREATE INDEX IF NOT EXISTS idx_acts_status ON activities(status);
CREATE INDEX IF NOT EXISTS idx_acts_completed ON activities(completed, due_at);
CREATE INDEX IF NOT EXISTS idx_acts_phone_created ON activities(phone, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_leads_phone_created ON leads(phone, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_leads_status_updated ON leads(status, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_acts_related_created ON activities(related_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_acts_appointment_due ON activities(due_at) WHERE type = 'appointment';
CREATE INDEX IF NOT EXISTS idx_msgs_conv ON messages(conversation_id, created_at);

-- ============================================================================
-- IWG AUTONOMOUS VIRAL MEDIA & LEAD-CONVERSION ENGINE (CLOSED-LOOP ATTRIBUTION)
-- ============================================================================
CREATE TABLE IF NOT EXISTS social_campaigns_posts (
  id TEXT PRIMARY KEY,
  platform TEXT NOT NULL,
  format TEXT NOT NULL,
  pillar TEXT NOT NULL,
  hook_archetype TEXT NOT NULL,
  hook_text TEXT NOT NULL,
  caption TEXT NOT NULL,
  cta_type TEXT NOT NULL DEFAULT 'call_and_book',
  tracking_code TEXT NOT NULL UNIQUE,
  media_urls JSONB NOT NULL DEFAULT '[]'::jsonb,
  remote_post_id TEXT,
  permalink TEXT,
  published_at TIMESTAMPTZ,
  predicted_virality_score REAL NOT NULL DEFAULT 90,
  quality_gate_score REAL NOT NULL DEFAULT 9.0,
  status TEXT NOT NULL DEFAULT 'queued',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS social_engagement_snapshots (
  id TEXT PRIMARY KEY,
  post_id TEXT NOT NULL REFERENCES social_campaigns_posts(id) ON DELETE CASCADE,
  window_label TEXT NOT NULL DEFAULT '1h',
  checked_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  impressions INTEGER NOT NULL DEFAULT 0,
  reach INTEGER NOT NULL DEFAULT 0,
  likes INTEGER NOT NULL DEFAULT 0,
  comments INTEGER NOT NULL DEFAULT 0,
  shares INTEGER NOT NULL DEFAULT 0,
  saves INTEGER NOT NULL DEFAULT 0,
  video_avg_watch_pct REAL NOT NULL DEFAULT 0,
  link_clicks INTEGER NOT NULL DEFAULT 0,
  dm_or_comment_triggers INTEGER NOT NULL DEFAULT 0,
  composite_conversion_score REAL NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS social_attributed_leads (
  id TEXT PRIMARY KEY,
  post_id TEXT REFERENCES social_campaigns_posts(id) ON DELETE SET NULL,
  tracking_code TEXT NOT NULL,
  lead_id TEXT REFERENCES leads(id) ON DELETE SET NULL,
  channel TEXT NOT NULL DEFAULT 'landing_link',
  caller_or_prospect_name TEXT,
  phone TEXT,
  email TEXT,
  keyword_triggered TEXT,
  utm_source TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS social_winning_playbook (
  id TEXT PRIMARY KEY,
  dimension TEXT NOT NULL,
  rule_text TEXT NOT NULL,
  win_rate_lift REAL NOT NULL DEFAULT 0,
  sample_size INTEGER NOT NULL DEFAULT 1,
  confidence REAL NOT NULL DEFAULT 0.75,
  active BOOLEAN NOT NULL DEFAULT TRUE,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_social_posts_platform_pub ON social_campaigns_posts(platform, published_at DESC);
CREATE INDEX IF NOT EXISTS idx_social_posts_tracking ON social_campaigns_posts(tracking_code);
CREATE INDEX IF NOT EXISTS idx_social_snaps_post ON social_engagement_snapshots(post_id, checked_at DESC);
CREATE INDEX IF NOT EXISTS idx_social_leads_post ON social_attributed_leads(post_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_social_leads_code ON social_attributed_leads(tracking_code);

-- ============================================================================
-- GENETIC CREATIVE EVOLUTION, DEAD ANGLES GRAVEYARD & 3-AGENT VIRAL JURY
-- ============================================================================
CREATE TABLE IF NOT EXISTS social_hook_genes (
  id TEXT PRIMARY KEY,
  hook_formula TEXT NOT NULL,
  visual_layout TEXT NOT NULL,
  pacing_wpm INTEGER NOT NULL DEFAULT 155,
  cta_style TEXT NOT NULL DEFAULT 'comment_keyword_plus_call',
  generation_num INTEGER NOT NULL DEFAULT 1,
  avg_hold_rate REAL NOT NULL DEFAULT 65.0,
  share_save_rate REAL NOT NULL DEFAULT 4.5,
  lead_conversion_rate REAL NOT NULL DEFAULT 1.8,
  bottom_30_strikes INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'champion' CHECK (status IN ('champion', 'challenger', 'graveyard')),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS social_post_critiques (
  id TEXT PRIMARY KEY,
  post_id TEXT REFERENCES social_campaigns_posts(id) ON DELETE SET NULL,
  tracking_code TEXT NOT NULL,
  gene_id TEXT REFERENCES social_hook_genes(id) ON DELETE SET NULL,
  iteration INTEGER NOT NULL DEFAULT 1,
  scroller_score REAL NOT NULL DEFAULT 0,
  art_director_score REAL NOT NULL DEFAULT 0,
  broker_compliance_score REAL NOT NULL DEFAULT 0,
  overall_min_score REAL NOT NULL DEFAULT 0,
  passed BOOLEAN NOT NULL DEFAULT FALSE,
  feedback_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_social_genes_status ON social_hook_genes(status, generation_num DESC);
CREATE INDEX IF NOT EXISTS idx_social_critiques_code ON social_post_critiques(tracking_code, iteration ASC);

-- ============================================================================
-- DAILY 65+ MULTICULTURAL PHOTO GENERATOR & SOCIAL QUEUE FEEDER
-- ============================================================================
CREATE TABLE IF NOT EXISTS iwg_generated_media_assets (
  id TEXT PRIMARY KEY,
  created_date TEXT NOT NULL,
  ethnic_group TEXT NOT NULL,
  activity_scene TEXT NOT NULL,
  aspect_ratio TEXT NOT NULL,
  local_path TEXT NOT NULL,
  public_url TEXT NOT NULL,
  branded_local_path TEXT,
  branded_public_url TEXT,
  vision_score REAL NOT NULL DEFAULT 9.0,
  queued_post_id TEXT,
  headline TEXT,
  caption TEXT,
  slot_time_mst TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_iwg_media_date ON iwg_generated_media_assets(created_date DESC, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_iwg_media_ethnic ON iwg_generated_media_assets(ethnic_group, created_at DESC);

-- ============================================================================
-- MORNING OVERLORD AUDIT, 8:55 AM REPORT-TO-WORK & 9:30 AM OUTBOUND DIALER
-- ============================================================================
CREATE TABLE IF NOT EXISTS overlord_morning_reports (
  id TEXT PRIMARY KEY,
  report_date TEXT NOT NULL,
  overall_ok BOOLEAN NOT NULL DEFAULT TRUE,
  overnight_inbound_calls INTEGER NOT NULL DEFAULT 0,
  overnight_new_leads INTEGER NOT NULL DEFAULT 0,
  eligible_outbound_queue INTEGER NOT NULL DEFAULT 0,
  auto_heals_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  checks_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS sarah_shift_directives (
  shift_date TEXT PRIMARY KEY,
  shift_approved BOOLEAN NOT NULL DEFAULT TRUE,
  paused BOOLEAN NOT NULL DEFAULT FALSE,
  start_time_mst TEXT NOT NULL DEFAULT '09:30',
  focus_filter TEXT,
  king_notes TEXT,
  briefing_call_status TEXT NOT NULL DEFAULT 'pending',
  briefing_attempts INTEGER NOT NULL DEFAULT 0,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS sarah_call_audits (
  id TEXT PRIMARY KEY,
  lead_id TEXT,
  direction TEXT NOT NULL DEFAULT 'outbound',
  phone TEXT,
  contact_name TEXT,
  outcome TEXT NOT NULL DEFAULT 'completed',
  appointment_booked BOOLEAN NOT NULL DEFAULT FALSE,
  transcript TEXT,
  summary TEXT,
  supervisor_flags JSONB NOT NULL DEFAULT '[]'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_overlord_reports_date ON overlord_morning_reports(report_date DESC);
CREATE INDEX IF NOT EXISTS idx_sarah_audits_created ON sarah_call_audits(created_at DESC);

-- ============================================================================
-- UNIVERSAL API TOKEN VAULT, OAUTH BROKER & AI CREDENTIAL AGENT
-- ============================================================================
CREATE TABLE IF NOT EXISTS universal_api_clients (
  id TEXT PRIMARY KEY,
  client_name TEXT NOT NULL UNIQUE,
  token_prefix TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  allowed_providers JSONB NOT NULL DEFAULT '["*"]'::jsonb,
  role TEXT NOT NULL DEFAULT 'service',
  active BOOLEAN NOT NULL DEFAULT TRUE,
  last_used_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS provider_credential_vault (
  provider TEXT PRIMARY KEY,
  display_name TEXT NOT NULL,
  auth_type TEXT NOT NULL DEFAULT 'api_key',
  encrypted_payload TEXT NOT NULL,
  iv_hex TEXT NOT NULL,
  auth_tag_hex TEXT NOT NULL,
  scopes JSONB NOT NULL DEFAULT '[]'::jsonb,
  expires_at TIMESTAMPTZ,
  health_status TEXT NOT NULL DEFAULT 'healthy',
  last_verified_at TIMESTAMPTZ,
  last_error TEXT,
  ai_diagnosis TEXT,
  reauth_url TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS universal_token_audit_log (
  id TEXT PRIMARY KEY,
  client_id TEXT,
  client_name TEXT,
  provider TEXT NOT NULL,
  action TEXT NOT NULL,
  status_code INTEGER NOT NULL DEFAULT 200,
  detail TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_vault_audit_created ON universal_token_audit_log(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_vault_clients_hash ON universal_api_clients(token_hash);

-- ============================================================================
-- DUAL-MODE UNIVERSAL API TOKEN VAULT & MULTI-TENANT SAAS PLATFORM (v1)
-- ============================================================================
CREATE TABLE IF NOT EXISTS vault_tenants (
  id TEXT PRIMARY KEY,
  slug TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  plan_tier TEXT NOT NULL DEFAULT 'starter' CHECK (plan_tier IN ('starter', 'growth', 'enterprise', 'internal_root')),
  monthly_quota INTEGER NOT NULL DEFAULT 25000,
  rate_limit_per_min INTEGER NOT NULL DEFAULT 120,
  encrypted_dek TEXT NOT NULL,
  dek_iv_hex TEXT NOT NULL,
  dek_tag_hex TEXT NOT NULL,
  owner_email TEXT,
  stripe_customer_id TEXT,
  webhook_url TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS vault_tenant_members (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES vault_tenants(id) ON DELETE CASCADE,
  email TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  name TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'owner',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS vault_provider_connections (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES vault_tenants(id) ON DELETE CASCADE,
  provider TEXT NOT NULL,
  display_name TEXT NOT NULL,
  auth_type TEXT NOT NULL DEFAULT 'oauth2' CHECK (auth_type IN ('oauth2', 'api_key', 'bearer')),
  base_url TEXT,
  encrypted_secret TEXT NOT NULL,
  secret_iv_hex TEXT NOT NULL,
  secret_tag_hex TEXT NOT NULL,
  byo_oauth_client_id TEXT,
  scopes JSONB NOT NULL DEFAULT '[]'::jsonb,
  expires_at TIMESTAMPTZ,
  health_status TEXT NOT NULL DEFAULT 'healthy',
  last_verified_at TIMESTAMPTZ,
  last_error TEXT,
  ai_diagnosis TEXT,
  reconnect_token TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, provider)
);

CREATE TABLE IF NOT EXISTS vault_universal_tokens (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES vault_tenants(id) ON DELETE CASCADE,
  label TEXT NOT NULL,
  environment TEXT NOT NULL DEFAULT 'live' CHECK (environment IN ('live', 'test', 'iwg', 'iwg_inf')),
  token_prefix TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  allowed_providers JSONB NOT NULL DEFAULT '["*"]'::jsonb,
  allowed_methods JSONB NOT NULL DEFAULT '["GET","POST","PUT","PATCH","DELETE"]'::jsonb,
  rate_limit_per_min INTEGER DEFAULT NULL,
  is_eternal BOOLEAN NOT NULL DEFAULT TRUE,
  expires_at TIMESTAMPTZ DEFAULT NULL,
  unlimited_quota BOOLEAN NOT NULL DEFAULT TRUE,
  active BOOLEAN NOT NULL DEFAULT TRUE,
  last_used_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS vault_upstream_key_pool (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES vault_tenants(id) ON DELETE CASCADE,
  provider TEXT NOT NULL,
  label TEXT NOT NULL,
  encrypted_key TEXT NOT NULL,
  key_iv_hex TEXT NOT NULL,
  key_tag_hex TEXT NOT NULL,
  priority INTEGER NOT NULL DEFAULT 10,
  rpm_limit INTEGER NOT NULL DEFAULT 60,
  cooldown_until TIMESTAMPTZ DEFAULT NULL,
  total_calls INTEGER NOT NULL DEFAULT 0,
  failover_count INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'healthy',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, provider, label)
);

CREATE TABLE IF NOT EXISTS vault_usage_ledger (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES vault_tenants(id) ON DELETE CASCADE,
  token_id TEXT,
  connection_id TEXT,
  provider TEXT NOT NULL,
  method TEXT NOT NULL,
  endpoint_path TEXT NOT NULL,
  status_code INTEGER NOT NULL DEFAULT 200,
  latency_ms INTEGER NOT NULL DEFAULT 0,
  error_detail TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_v_conn_tenant ON vault_provider_connections(tenant_id, provider);
CREATE INDEX IF NOT EXISTS idx_v_tok_hash ON vault_universal_tokens(token_hash);
CREATE INDEX IF NOT EXISTS idx_v_tok_tenant ON vault_universal_tokens(tenant_id, active);
CREATE INDEX IF NOT EXISTS idx_v_usage_tenant_date ON vault_usage_ledger(tenant_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_v_pool_tenant_prov ON vault_upstream_key_pool(tenant_id, provider, priority ASC);

-- ============================================================================
-- MASTER MISSION CONTROL & APP SERVICING AUDIT LOG
-- ============================================================================
CREATE TABLE IF NOT EXISTS ops_service_audit_log (
  id TEXT PRIMARY KEY,
  actor_email TEXT NOT NULL,
  action TEXT NOT NULL,
  target TEXT,
  params_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  ok BOOLEAN NOT NULL DEFAULT TRUE,
  result_summary TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_ops_audit_created ON ops_service_audit_log(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_social_playbook_active ON social_winning_playbook(dimension, active, win_rate_lift DESC);

-- ============================================================================
-- ZERO-DUPLICATE PERCEPTUAL IMAGE LOCK VAULT (SHA-256 + 64-BIT dHash)
-- ============================================================================
CREATE TABLE IF NOT EXISTS social_used_image_vault (
  id TEXT PRIMARY KEY,
  raw_sha256 TEXT NOT NULL UNIQUE,
  final_sha256 TEXT NOT NULL UNIQUE,
  perceptual_dhash_64 TEXT NOT NULL,
  ethnic_group TEXT NOT NULL,
  activity_slug TEXT NOT NULL,
  setting_slug TEXT NOT NULL,
  camera_style TEXT NOT NULL,
  platform TEXT NOT NULL,
  remote_post_id TEXT,
  file_path TEXT,
  burned_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_social_vault_dhash ON social_used_image_vault(perceptual_dhash_64);
CREATE INDEX IF NOT EXISTS idx_social_vault_scene ON social_used_image_vault(activity_slug, setting_slug, burned_at DESC);
CREATE INDEX IF NOT EXISTS idx_social_vault_platform ON social_used_image_vault(platform, burned_at DESC);

-- ============================================================================
-- AUTONOMOUS COMPETITOR AD SPY & AUTO-BEAT CREATIVE UPGRADER
-- ============================================================================
CREATE TABLE IF NOT EXISTS social_competitor_benchmarks (
  id TEXT PRIMARY KEY,
  competitor_name TEXT NOT NULL,
  ad_archive_id TEXT NOT NULL UNIQUE,
  days_running INTEGER NOT NULL DEFAULT 14,
  variant_count INTEGER NOT NULL DEFAULT 1,
  detected_format TEXT NOT NULL DEFAULT 'image',
  extracted_hook_structure TEXT NOT NULL,
  visual_layout_recipe JSONB NOT NULL DEFAULT '{}'::jsonb,
  pain_point_category TEXT NOT NULL,
  benchmark_strength_score NUMERIC NOT NULL DEFAULT 88,
  iwg_counter_formula TEXT NOT NULL,
  captured_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE social_campaigns_posts ADD COLUMN IF NOT EXISTS beating_benchmark_id TEXT;
ALTER TABLE social_campaigns_posts ADD COLUMN IF NOT EXISTS auto_upgraded_count INTEGER NOT NULL DEFAULT 0;

CREATE INDEX IF NOT EXISTS idx_comp_bench_score ON social_competitor_benchmarks(benchmark_strength_score DESC, captured_at DESC);
