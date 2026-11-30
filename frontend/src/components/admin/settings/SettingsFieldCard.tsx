export const ALLOWED_SITE_CONFIG_KEYS = [
  'site_name',
  'site_desc',
  'allow_public',
  'max_daily_gen',
  'upload_dir',
  'video_upload_dir',
  'login_rate_limit',
  'generate_rate_limit',
  'max_ai_concurrency',
  'imgbb_api_key',
  'clear_imgbb_api_key',
  'web_search_provider',
  'web_search_api_key',
  'clear_web_search_api_key',
  'web_search_base_url',
  'announcement_enabled',
  'announcement_title',
  'announcement_content',
  'announcement_revision',
  'product_understanding_enabled',
  'image_upscale_enabled',
  'image_retention_hours',
  'log_retention_hours',
  'infinite_canvas_enabled',
  'infinite_canvas_url',
  'model_library_enabled',
  'model_library_source_url',
  'register_auto_approve',
  'global_system_prompt',
] as const;

export function announcementRevision(enabled: string, title: string, content: string): string {
  const input = `${enabled}\u0000${title.trim()}\u0000${content.trim()}`;
  let hash = 2166136261;
  for (let index = 0; index < input.length; index += 1) {
    hash ^= input.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return `v1-${(hash >>> 0).toString(16)}`;
}

export interface SettingsFieldOptions {
  type?: string;
  min?: number;
  max?: number;
  placeholder?: string;
  help?: string;
}

export function SettingsFieldCard({
  fieldKey,
  label,
  value,
  onChange,
  options = {},
}: {
  fieldKey: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  options?: SettingsFieldOptions;
}) {
  return (
    <div className="settings-field-card">
      <div className="settings-field-head">
        <label htmlFor={'admin-setting-' + fieldKey} className="text-xs font-medium text-[var(--fg-muted)]">
          {label}
        </label>
        {options.help && (
          <span className="settings-help-dot" title={options.help} aria-hidden="true">
            ?
          </span>
        )}
      </div>
      <input
        id={'admin-setting-' + fieldKey}
        className="input-field settings-pill-input w-full text-sm"
        type={options.type}
        min={options.min}
        max={options.max}
        placeholder={options.placeholder}
        aria-describedby={options.help ? 'admin-setting-' + fieldKey + '-help' : undefined}
        value={value}
        onChange={event => onChange(event.target.value)}
      />
      {options.help && (
        <p id={'admin-setting-' + fieldKey + '-help'} className="mt-1 text-[11px] leading-4 text-[var(--fg-subtle)]">
          {options.help}
        </p>
      )}
    </div>
  );
}
