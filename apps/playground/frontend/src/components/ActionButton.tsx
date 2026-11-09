import type { ReactNode } from 'react';
import { Icon } from '@iconify/react';
import { Button as UiButton } from '@/components/ui/button';
import type { IconLike } from '@/lib/icons';

interface ActionButtonProps extends React.ComponentProps<typeof UiButton> {
  icon?: IconLike;
  children?: ReactNode;
}

/** 工作台按钮：带可选前置图标；className 含 "primary" 时使用主色变体。 */
export function ActionButton({ icon, children, className = '', ...props }: ActionButtonProps) {
  return <UiButton variant={className.includes('primary') ? 'default' : 'secondary'} className={`button ${className}`} {...props}>
    {icon && <Icon icon={icon} aria-hidden="true" />}
    {children}
  </UiButton>;
}
