import { Box, FormControl, ListItemText, SelectChangeEvent, Typography } from "@mui/material";
import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { getGroupList } from "../../../api/api";
import { GroupEnt } from "../../../api/dashboard";
import { useAppDispatch } from "../../../redux/hooks";
import FacebookCircularProgress from "../../Common/CircularProgress";
import { DenseSelect, SquareChip } from "../../Common/StyledComponents";
import { SquareMenuItem } from "../../FileManager/ContextMenu/ContextMenu";
import InPrivate from "../../Icons/InPrivate";
import { AnonymousGroupID } from "../Group/GroupRow";

export interface MultipleGroupSelectionInputProps {
  value: number[];
  onChange: (value: number[]) => void;
  includeAnonymous?: boolean;
  groups?: GroupEnt[];
  loading?: boolean;
  emptyText?: string;
  fullWidth?: boolean;
}

const MultipleGroupSelectionInput = ({
  value,
  onChange,
  includeAnonymous = true,
  groups: externalGroups,
  loading: externalLoading,
  emptyText,
  fullWidth,
}: MultipleGroupSelectionInputProps) => {
  const { t } = useTranslation("dashboard");
  const dispatch = useAppDispatch();
  const [internalLoading, setInternalLoading] = useState(externalGroups === undefined);
  const [internalGroups, setInternalGroups] = useState<GroupEnt[]>([]);

  useEffect(() => {
    if (externalGroups !== undefined) {
      return;
    }
    setInternalLoading(true);
    dispatch(
      getGroupList({
        page_size: 1000,
        page: 1,
        order_by: "id",
        order_direction: "asc",
      }),
    )
      .then((res) => {
        setInternalGroups(res.groups);
      })
      .finally(() => {
        setInternalLoading(false);
      });
  }, [dispatch, externalGroups]);

  const loading = externalGroups !== undefined ? externalLoading ?? false : internalLoading;
  const groups = useMemo(() => {
    const raw = externalGroups ?? internalGroups;
    return includeAnonymous ? raw : raw.filter((g) => g.id !== AnonymousGroupID);
  }, [externalGroups, internalGroups, includeAnonymous]);

  const groupMap = useMemo(
    () =>
      groups.reduce(
        (acc, g) => {
          acc[g.id] = g;
          return acc;
        },
        {} as Record<number, GroupEnt>,
      ),
    [groups],
  );

  const handleChange = (event: SelectChangeEvent<unknown>) => {
    const {
      target: { value: next },
    } = event;
    onChange(next as number[]);
  };

  return (
    <FormControl fullWidth={fullWidth}>
      <DenseSelect
        multiple
        displayEmpty
        disabled={loading}
        value={value}
        onChange={handleChange}
        sx={{
          minHeight: 39,
        }}
        MenuProps={{
          PaperProps: { sx: { maxWidth: 260 } },
          MenuListProps: {
            sx: {
              "& .MuiMenuItem-root": {
                whiteSpace: "normal",
              },
            },
          },
        }}
        renderValue={(selected) => {
          if (loading) {
            return <FacebookCircularProgress size={20} sx={{ mt: "1px" }} />;
          }
          const ids = selected as number[];
          if (ids.length === 0) {
            return (
              <ListItemText
                primary={<em>{emptyText ?? t("settings.allGroups")}</em>}
                slotProps={{
                  primary: { color: "textSecondary", variant: "body2" },
                }}
              />
            );
          }
          return (
            <Box sx={{ display: "flex", flexWrap: "wrap", gap: 0.5 }}>
              {ids.map((id) =>
                groupMap[id] ? (
                  <SquareChip size="small" key={id} label={groupMap[id].name} />
                ) : (
                  <SquareChip size="small" key={id} label={t("group.deletedGroup", { id })} />
                ),
              )}
            </Box>
          );
        }}
      >
        {groups.map((g) => (
          <SquareMenuItem key={g.id} value={g.id}>
            <Box sx={{ display: "flex", flexDirection: "column" }}>
              <Box sx={{ display: "flex", alignItems: "center", gap: 0.75 }}>
                <Typography variant="body2" fontWeight={600}>
                  {g.name}
                </Typography>
                {g.id === AnonymousGroupID && <InPrivate fontSize="small" sx={{ color: "text.secondary" }} />}
              </Box>
              {g.id === AnonymousGroupID && (
                <Typography variant="caption" color="textSecondary">
                  {t("group.anonymous")}
                </Typography>
              )}
            </Box>
          </SquareMenuItem>
        ))}
        {value
          .filter((id) => !groupMap[id])
          .map((id) => (
            <SquareMenuItem key={id} value={id}>
              <Typography variant="body2" fontWeight={600} color="textSecondary">
                {t("group.deletedGroup", { id })}
              </Typography>
            </SquareMenuItem>
          ))}
      </DenseSelect>
    </FormControl>
  );
};

export default MultipleGroupSelectionInput;
