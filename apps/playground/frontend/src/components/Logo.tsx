/** CT Player logo: a C ring (brand/connection) + a play triangle (video); colors match the testbed's gold theme. */

interface LogoProps {
  size?: number;
  className?: string;
  label?: string;
}

export function Logo({ size = 32, className, label = 'CT Player 播放器测试台' }: LogoProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" className={className} role="img" aria-label={label}>
      <rect x="0.5" y="0.5" width="31" height="31" rx="7.5" fill="#29292b" stroke="#6d6037" />
      <path d="M 20.5 10.5 A 7.6 7.6 0 1 0 20.5 21.5" fill="none" stroke="#f3c94e" strokeWidth="3.2" strokeLinecap="round" />
      <path d="M17.2 11.9 L23.2 16 L17.2 20.1 Z" fill="#f1f1f2" />
    </svg>
  );
}
