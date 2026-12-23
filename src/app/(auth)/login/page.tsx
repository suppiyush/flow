import { LoginForm } from "@/features/auth/components/login-form";
import { githubConfigured, googleConfigured } from "@/lib/auth";
import { requireUnauth } from "@/lib/auth-utils";

const Page = async () => {
  await requireUnauth();

  return <LoginForm github={githubConfigured} google={googleConfigured} />;
};

export default Page;
