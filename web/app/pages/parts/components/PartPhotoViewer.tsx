import CloseIcon from "@mui/icons-material/Close";
import DownloadIcon from "@mui/icons-material/Download";
import {
  Alert,
  Box,
  Button,
  CircularProgress,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  IconButton,
  Stack,
} from "@mui/material";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useObjectUrl } from "../../../core/hooks/useObjectUrl";
import { documentQueries } from "../../../core/queries/documentQueries";

interface PartPhotoViewerProps {
  file: File | null;
  documentId: string | null;
  fileName: string;
  onClose: () => void;
}

/** Loads the untouched original only while open. Unsupported originals use the compatible display image. */
export function PartPhotoViewer({ file, documentId, fileName, onClose }: PartPhotoViewerProps) {
  const { t } = useTranslation("parts");
  const [actualSize, setActualSize] = useState(false);
  const [originalDecodeFailed, setOriginalDecodeFailed] = useState(false);
  const [previewDecodeFailed, setPreviewDecodeFailed] = useState(false);
  const [dimensions, setDimensions] = useState({ width: 0, height: 0 });
  const original = useQuery({
    queryKey: ["document-content", documentId, "original"],
    queryFn: ({ signal }) => documentQueries.getContentAsync(documentId!, "original", { signal }),
    enabled: Boolean(documentId) && !file,
    staleTime: Number.POSITIVE_INFINITY,
    gcTime: 0,
  });
  const originalBlob = file ?? original.data;
  const compatible =
    Boolean(documentId) && (originalDecodeFailed || /image\/(heic|heif)/i.test(originalBlob?.type ?? ""));
  const display = useQuery({
    queryKey: ["document-content", documentId, "display"],
    queryFn: ({ signal }) => documentQueries.getContentAsync(documentId!, "display", { signal }),
    enabled: compatible,
    staleTime: Number.POSITIVE_INFINITY,
    gcTime: 0,
  });
  const originalUrl = useObjectUrl(originalBlob);
  const imageUrl = useObjectUrl(compatible ? display.data : originalBlob);
  const failed = previewDecodeFailed || (!documentId && originalDecodeFailed);
  const loading = !imageUrl && !(compatible ? display.isError : original.isError);
  const loadError = compatible ? display.isError : original.isError;

  return (
    <Dialog
      open
      onClose={onClose}
      fullWidth
      maxWidth="xl"
      aria-labelledby="photo-viewer-title"
      data-testid="photo-viewer"
      slotProps={{ paper: { sx: { height: "90dvh" } } }}
    >
      <DialogTitle id="photo-viewer-title" sx={{ pr: 7, overflowWrap: "anywhere" }}>
        {fileName}
        <IconButton aria-label={t("edit.closePhoto")} onClick={onClose} sx={{ position: "absolute", right: 8, top: 8 }}>
          <CloseIcon />
        </IconButton>
      </DialogTitle>
      {compatible && <Alert severity="info">{t("edit.compatiblePreview")}</Alert>}
      <DialogContent
        dividers
        sx={{ p: 0, overflow: "auto", bgcolor: "action.hover", minHeight: 0 }}
        data-testid="photo-viewer-scroll"
        tabIndex={0}
        role="region"
        aria-label={fileName}
      >
        <Box
          sx={{
            p: 2,
            minWidth: "100%",
            minHeight: "100%",
            width: actualSize ? dimensions.width + 32 : undefined,
            height: actualSize ? dimensions.height + 32 : "100%",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            boxSizing: "border-box",
          }}
        >
          {loadError || failed ? (
            <Alert
              severity="error"
              action={
                loadError ? (
                  <Button onClick={() => void (compatible ? display : original).refetch()}>
                    {t("edit.retryPhoto")}
                  </Button>
                ) : undefined
              }
            >
              {t(failed ? "edit.previewUnavailable" : "edit.photoLoadFailed")}
            </Alert>
          ) : loading ? (
            <CircularProgress aria-label={t("edit.loadingPhoto")} />
          ) : (
            <Box
              component="img"
              key={compatible ? "display" : "original"}
              src={imageUrl ?? undefined}
              alt={fileName}
              data-testid="photo-viewer-image"
              onLoad={(event) =>
                setDimensions({ width: event.currentTarget.naturalWidth, height: event.currentTarget.naturalHeight })
              }
              onError={() => (compatible ? setPreviewDecodeFailed(true) : setOriginalDecodeFailed(true))}
              sx={{
                display: "block",
                objectFit: "contain",
                width: actualSize ? dimensions.width : "auto",
                height: actualSize ? dimensions.height : "auto",
                maxWidth: actualSize ? "none" : "100%",
                maxHeight: actualSize ? "none" : "100%",
              }}
            />
          )}
        </Box>
      </DialogContent>
      <DialogActions sx={{ justifyContent: "space-between", flexWrap: "wrap", gap: 1 }}>
        <Stack direction="row" spacing={1}>
          <Button onClick={() => setActualSize(false)} variant={!actualSize ? "contained" : "text"}>
            {t("edit.fitPhoto")}
          </Button>
          <Button
            onClick={() => setActualSize(true)}
            variant={actualSize ? "contained" : "text"}
            disabled={!dimensions.width || failed || loadError}
          >
            {t("edit.actualPhotoSize")}
          </Button>
        </Stack>
        <Button
          component="a"
          href={originalUrl ?? undefined}
          download={fileName}
          disabled={!originalUrl}
          startIcon={<DownloadIcon />}
        >
          {t("edit.downloadOriginal")}
        </Button>
      </DialogActions>
    </Dialog>
  );
}
