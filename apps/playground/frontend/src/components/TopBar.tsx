import { Link, useLocation } from 'react-router';
import { Icon } from '@iconify/react';
import { Logo } from '@/components/Logo';
import { icons } from '@/lib/icons';
import { stateLabels } from '@/config';
import type { TestbedState } from '@/types';

interface TopBarProps {
  state: TestbedState;
}

export function TopBar({ state }: TopBarProps) {
  const location = useLocation();
  return (
    <header className="topbar">
      <Logo size={32} className="mark-logo" />
      <div className="top-actions">
        <span className={`connection ${state}`}><i /> {stateLabels[state] || state}</span>
        <Link className="button logs-link" to={{ pathname: '/logs', search: location.search }}><Icon icon={icons.terminal} />查看日志</Link>
      </div>
    </header>
  );
}
