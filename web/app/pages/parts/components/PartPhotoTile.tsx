import DeleteOutlineIcon from "@mui/icons-material/DeleteOutlined";
import StarIcon from "@mui/icons-material/Star";
import StarBorderIcon from "@mui/icons-material/StarBorder";
import { Box, ButtonBase, Chip, IconButton, Paper, Stack, Tooltip, Typography } from "@mui/material";
import { useState } from "react";
import { useFormContext, useWatch } from "react-hook-form";
import { useTranslation } from "react-i18next";
import { useObjectUrl } from "../../../core/hooks/useObjectUrl";
import { DocumentImage } from "../../../components/DocumentImage";
import type { PartFormValues, PartPhoto } from "../types/part";
import { PartPhotoViewer } from "./PartPhotoViewer";

const STATUS_COLOUR = { new: "info", pending: "default", ready: "success", failed: "error" } as const;

interface PartPhotoTileProps {
  index: number;
  /** The saved photo, for its processing status; null for a new file. */
  saved: PartPhoto | null;
  disabled: boolean;
  onMakeDefault: () => void;
  onRemove: () => void;
}

export function PartPhotoTile({ index, saved, disabled, onMakeDefault, onRemove }: PartPhotoTileProps) {
  const { t } = useTranslation("parts");
  const [viewing, setViewing] = useState(false);
  const { control, formState } = useFormContext<PartFormValues>();
  const photo = useWatch({ control, name: `photos.${index}` });
  const fileError = formState.errors.photos?.[index]?.file?.message;
  const status = saved?.status ?? "new";

  return (
    <Paper
      variant="outlined"
      sx={{
        p: 1,
        minWidth: 0,
        display: "flex",
        flexDirection: "column",
        borderColor: photo.isDefault ? "primary.main" : "divider",
        borderWidth: photo.isDefault ? 2 : 1,
      }}
      data-testid="photo-tile"
    >
      <ButtonBase
        type="button"
        aria-label={t("edit.viewPhoto", { name: photo.fileName })}
        data-testid="photo-view"
        onClick={() => setViewing(true)}
        disabled={!photo.file && !(photo.documentId && status === "ready")}
        sx={{
          width: "100%",
          minHeight: 0,
          "& > img": { position: "absolute", inset: 0 },
          aspectRatio: "1",
          flexShrink: 0,
          mb: 1,
          overflow: "hidden",
          borderRadius: 1,
          bgcolor: "action.hover",
          "&.Mui-focusVisible": { outline: "2px solid", outlineColor: "primary.main" },
        }}
      >
        {photo.file ? (
          <NewPhotoPreview file={photo.file} />
        ) : photo.documentId && status === "ready" ? (
          <DocumentImage documentId={photo.documentId} variant="display" size="100%" />
        ) : null}
      </ButtonBase>
      {viewing && (
        <PartPhotoViewer
          file={photo.file}
          documentId={photo.documentId}
          fileName={photo.fileName}
          onClose={() => setViewing(false)}
        />
      )}
      <Typography variant="caption" noWrap title={photo.fileName} sx={{ display: "block" }}>
        {photo.fileName}
      </Typography>
      <Chip
        size="small"
        color={STATUS_COLOUR[status]}
        label={t(`edit.photoStatus.${status}`)}
        title={saved?.failureReason ?? undefined}
        sx={{
          maxWidth: "100%",
          height: "auto",
          alignSelf: "flex-start",
          mt: 0.5,
          "& .MuiChip-label": { whiteSpace: "normal", overflowWrap: "anywhere", py: 0.5 },
        }}
      />
      {status === "failed" && saved?.failureReason && (
        <Typography
          variant="caption"
          color="error"
          sx={{ display: "block", mt: 0.5, overflowWrap: "anywhere" }}
          data-testid="photo-failure"
        >
          {saved.failureReason}
        </Typography>
      )}
      {fileError && (
        <Typography variant="caption" color="error" sx={{ display: "block", mt: 0.5, overflowWrap: "anywhere" }}>
          {fileError}
        </Typography>
      )}
      <Stack direction="row" sx={{ alignItems: "center", justifyContent: "flex-end", gap: 0.5, mt: "auto", pt: 1 }}>
        <Tooltip title={photo.isDefault ? t("edit.isDefault") : t("edit.makeDefault")}>
          <span>
            <IconButton
              size="small"
              color={photo.isDefault ? "primary" : "default"}
              onClick={onMakeDefault}
              disabled={disabled || photo.isDefault}
              aria-label={photo.isDefault ? t("edit.isDefault") : t("edit.makeDefault")}
              data-testid="photo-default"
            >
              {photo.isDefault ? <StarIcon fontSize="small" /> : <StarBorderIcon fontSize="small" />}
            </IconButton>
          </span>
        </Tooltip>
        {!disabled && (
          <Tooltip title={t("edit.removePhoto")}>
            <IconButton size="small" onClick={onRemove} aria-label={t("edit.removePhoto")} data-testid="photo-remove">
              <DeleteOutlineIcon fontSize="small" />
            </IconButton>
          </Tooltip>
        )}
      </Stack>
    </Paper>
  );
}

/** A picked file shown before it is saved. The object URL is released when the tile goes. */
function NewPhotoPreview({ file }: { file: File }) {
  const url = useObjectUrl(file);
  return url && <Box component="img" src={url} alt="" sx={{ width: "100%", height: "100%", objectFit: "cover" }} />;
}
