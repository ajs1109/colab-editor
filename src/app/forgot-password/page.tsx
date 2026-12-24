import type { Metadata } from 'next';
import React from 'react';
import { ForgotPasswordForm } from './ForgotPasswordForm';

export const metadata: Metadata = { title: 'Forgot password' };

const ForgotPasswordPage = () => {
  return (
    <div className="flex items-center justify-center h-minus-135">
      <ForgotPasswordForm />
    </div>
  );
};

export default ForgotPasswordPage;
