import { RegisterForm } from "@/features/auth/components/register-form";
import { githubConfigured, googleConfigured } from "@/lib/auth";
import { requireUnauth } from "@/lib/auth-utils";

const Page = async () => {
  await requireUnauth();

  return <RegisterForm github={githubConfigured} google={googleConfigured} />;
};

export default Page;
