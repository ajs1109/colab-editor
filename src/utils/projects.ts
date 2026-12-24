import { createClient } from "@/lib/apiClient";

const supabase = createClient();

// Row-level security hides rows the user may not change, and changing none of them is
// not an error for PostgREST, so check that something was changed.
function assertChanged(result: { data: unknown[] | null; error: unknown }) {
  if (result.error) throw result.error;
  if (!result.data?.length) throw new Error("Project not found, or not allowed");
}

async function setClosed(projectId: string, closed: boolean) {
  assertChanged(
    await supabase
      .from("projects")
      .update({ closed, updated_at: new Date() })
      .eq("id", projectId)
      .select("id")
  );
}

export const projects = {
  management: {
    delete: async (projectId: string) => {
      assertChanged(
        await supabase.from("projects").delete().eq("id", projectId).select("id")
      );
    },
    close: (projectId: string) => setClosed(projectId, true),
    reopen: (projectId: string) => setClosed(projectId, false),
  },
};
