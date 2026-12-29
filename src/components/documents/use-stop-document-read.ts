"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";

import { apiDelete } from "@/lib/api/api-fetch";
import { showErrorToast } from "@/lib/errors/error-toast";
import { useTranslations } from "@/lib/i18n/context";
import { queryKeys } from "@/lib/query-keys";

/**
 * Stop the read working on a document. The card and the sheet drop their
 * "processing" note on the refetch; that is the confirmation.
 */
export function useStopDocumentRead(documentId: string | null) {
  const { t } = useTranslations();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (runId: string) => apiDelete(`/api/ai-runs/${runId}`),
    onError: (failure) =>
      showErrorToast(t("common.unknownError"), { cause: failure }),
    onSettled: () => {
      if (documentId) {
        void queryClient.invalidateQueries({
          queryKey: queryKeys.inboundDocument(documentId),
        });
      }
      void queryClient.invalidateQueries({
        queryKey: queryKeys.inboundDocuments(),
      });
    },
  });
}
