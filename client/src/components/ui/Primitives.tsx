import React from 'react';
import { clsx, type ClassValue } from 'clsx';
import { twMerge } from 'tailwind-merge';
import * as DialogPrimitive from '@radix-ui/react-dialog';
import { X } from 'lucide-react';

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

export const Card: React.FC<React.HTMLAttributes<HTMLDivElement>> = ({
  className,
  children,
  ...props
}) => (
  <div
    className={cn(
      'rounded-[12px] border border-border bg-surface text-text',
      className
    )}
    {...props}
  >
    {children}
  </div>
);

export interface ButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: 'primary' | 'secondary' | 'ghost' | 'danger';
  size?: 'sm' | 'md' | 'lg';
}

export const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
  ({ className, variant = 'secondary', size = 'md', type = 'button', ...props }, ref) => {
    const variants = {
      primary:
        'bg-accent text-white dark:text-[#101412] border-transparent hover:bg-accent-hover font-medium',
      secondary:
        'bg-surface text-text border-border hover:bg-surface2 font-medium',
      ghost: 'bg-transparent text-text2 border-transparent hover:bg-surface2 hover:text-text',
      danger:
        'bg-error/10 text-error border-error/25 hover:bg-error/15 font-medium',
    };
    const sizes = {
      sm: 'h-8 px-2.5 text-[12px] gap-1.5',
      md: 'h-9 px-3.5 text-[13px] gap-2',
      lg: 'h-10 px-4 text-[14px] gap-2',
    };
    return (
      <button
        ref={ref}
        type={type}
        className={cn(
          'inline-flex items-center justify-center rounded-[8px] border transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40 disabled:opacity-50 disabled:pointer-events-none whitespace-nowrap',
          variants[variant],
          sizes[size],
          className
        )}
        {...props}
      />
    );
  }
);
Button.displayName = 'Button';

export const Input = React.forwardRef<
  HTMLInputElement,
  React.InputHTMLAttributes<HTMLInputElement>
>(({ className, ...props }, ref) => (
  <input
    ref={ref}
    className={cn(
      'h-9 w-full rounded-[8px] border border-border bg-surface px-3 text-[13px] text-text placeholder:text-muted focus:border-accent focus:outline-none focus:ring-2 focus:ring-accent/15 transition-colors duration-150',
      className
    )}
    {...props}
  />
));
Input.displayName = 'Input';

export const Textarea = React.forwardRef<
  HTMLTextAreaElement,
  React.TextareaHTMLAttributes<HTMLTextAreaElement>
>(({ className, ...props }, ref) => (
  <textarea
    ref={ref}
    className={cn(
      'w-full rounded-[8px] border border-border bg-surface px-3 py-2 text-[13px] text-text placeholder:text-muted focus:border-accent focus:outline-none focus:ring-2 focus:ring-accent/15 transition-colors duration-150',
      className
    )}
    {...props}
  />
));
Textarea.displayName = 'Textarea';

export const Select = React.forwardRef<
  HTMLSelectElement,
  React.SelectHTMLAttributes<HTMLSelectElement>
>(({ className, children, ...props }, ref) => (
  <select
    ref={ref}
    className={cn(
      'h-9 rounded-[8px] border border-border bg-surface px-2.5 text-[13px] text-text focus:border-accent focus:outline-none focus:ring-2 focus:ring-accent/15',
      className
    )}
    {...props}
  >
    {children}
  </select>
));
Select.displayName = 'Select';

export type BadgeTone = 'neutral' | 'accent' | 'success' | 'warning' | 'error';

export const Badge: React.FC<{
  tone?: BadgeTone;
  className?: string;
  children: React.ReactNode;
}> = ({ tone = 'neutral', className, children }) => {
  const tones: Record<BadgeTone, string> = {
    neutral: 'bg-surface2 text-text2 border-border',
    accent: 'bg-accent-subtle text-accent border-accent/20',
    success: 'bg-success/10 text-success border-success/20',
    warning: 'bg-warning/10 text-warning border-warning/20',
    error: 'bg-error/10 text-error border-error/20',
  };
  return (
    <span
      className={cn(
        'inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-medium whitespace-nowrap',
        tones[tone],
        className
      )}
    >
      {children}
    </span>
  );
};

export const EmptyState: React.FC<{
  icon: React.ReactNode;
  title: string;
  description: string;
  action?: React.ReactNode;
}> = ({ icon, title, description, action }) => (
  <div className="flex flex-col items-center justify-center rounded-[12px] border border-dashed border-border bg-surface/60 px-6 py-12 text-center">
    <div className="mb-3 flex h-11 w-11 items-center justify-center rounded-full bg-surface2 text-muted">
      {icon}
    </div>
    <h3 className="text-[14px] font-semibold text-text">{title}</h3>
    <p className="mt-1 max-w-md text-[13px] text-text2">{description}</p>
    {action && <div className="mt-4">{action}</div>}
  </div>
);

export const Modal: React.FC<{
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description?: string;
  maxWidthClass?: string;
  children: React.ReactNode;
}> = ({ open, onOpenChange, title, description, maxWidthClass = 'max-w-lg', children }) => (
  <DialogPrimitive.Root open={open} onOpenChange={onOpenChange}>
    <DialogPrimitive.Portal>
      <DialogPrimitive.Overlay className="fixed inset-0 z-50 bg-black/40 backdrop-blur-[1px]" />
      <DialogPrimitive.Content
        className={cn(
          'fixed left-1/2 top-1/2 z-50 w-[94vw] -translate-x-1/2 -translate-y-1/2 rounded-[12px] border border-border bg-surface p-5 shadow-lg focus:outline-none max-h-[90vh] overflow-y-auto',
          maxWidthClass
        )}
      >
        <div className="mb-4 flex items-start justify-between gap-4">
          <div>
            <DialogPrimitive.Title className="text-[16px] font-semibold text-text">
              {title}
            </DialogPrimitive.Title>
            {description && (
              <DialogPrimitive.Description className="mt-0.5 text-[12px] text-text2">
                {description}
              </DialogPrimitive.Description>
            )}
          </div>
          <DialogPrimitive.Close className="rounded-[6px] p-1 text-muted hover:bg-surface2 hover:text-text">
            <X className="h-4 w-4" />
          </DialogPrimitive.Close>
        </div>
        {children}
      </DialogPrimitive.Content>
    </DialogPrimitive.Portal>
  </DialogPrimitive.Root>
);
