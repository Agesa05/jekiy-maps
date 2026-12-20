import * as React from 'react';
import { cn } from '@/src/lib/utils';

export type InputProps = React.InputHTMLAttributes<HTMLInputElement>;

const Input = React.forwardRef<HTMLInputElement, InputProps>(
  ({ className, type, ...props }, ref) => {
    return (
      <input
        type={type}
        className={cn(
          'flex h-11 w-full rounded-xl border border-[#DCE5DC] bg-white px-4 py-2 text-sm text-[#26352C] placeholder:text-[#788278] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#245C43] focus-visible:border-[#245C43] disabled:cursor-not-allowed disabled:opacity-50',
          className
        )}
        ref={ref}
        {...props}
      />
    );
  }
);
Input.displayName = 'Input';

export { Input };
