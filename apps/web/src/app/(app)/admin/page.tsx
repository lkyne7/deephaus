import { notFound } from "next/navigation";
import { AdminGate } from "@/components/admin/admin-gate";
import { AdminView } from "@/components/admin/admin-view";
import { isStaffAdmin } from "@/lib/admin/access";
import { getAuthUser } from "@/lib/data/server-auth";

export const metadata = { title: "Admin" };
export const dynamic = "force-dynamic";

/** Dekki team tools. Anyone without the admin role sees a 404. */
export default async function AdminPage() {
  const user = await getAuthUser();
  if (!user || !(await isStaffAdmin(user.id))) notFound();
  return (
    <AdminGate>
      <AdminView />
    </AdminGate>
  );
}
