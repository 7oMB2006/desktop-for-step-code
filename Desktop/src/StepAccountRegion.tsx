export type StepRegion = 'cn' | 'global';
export const stepProfiles = {
  plan: { cn: 'step_plan', global: 'step_plan_oversea' },
  api: { cn: 'platform_cn', global: 'platform_oversea' },
} as const;

export function StepAccountRegion({ region, language, disabled, available, onChange }: {
  region: StepRegion; language: string; disabled: boolean;
  available?: (region: StepRegion) => boolean; onChange: (region: StepRegion) => void;
}) {
  const en = language === 'en';
  const label = en ? 'Account region' : '账户地区';
  return <div className="first-run-field-row account-region">
    <span>{label}</span>
    <div className="first-run-segmented" role="group" aria-label={label}>
      {(['cn', 'global'] as const).map(value => <button type="button" key={value}
        aria-pressed={region === value} disabled={disabled || available?.(value) === false}
        onClick={() => { if (region !== value) onChange(value); }}>
        {value === 'cn' ? en ? 'Mainland China' : '中国大陆' : en ? 'International' : '海外'}
      </button>)}
    </div>
  </div>;
}
