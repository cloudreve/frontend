import { LoadingButton } from "@mui/lab";
import { Alert, Box, Grow, styled } from "@mui/material";
import * as React from "react";
import { createContext, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { CSSTransition, SwitchTransition } from "react-transition-group";
import { getSettings, sendSetSetting } from "../../../api/api.ts";
import { useAppDispatch } from "../../../redux/hooks.ts";
import FacebookCircularProgress from "../../Common/CircularProgress.tsx";
import { SecondaryButton } from "../../Common/StyledComponents.tsx";
import ArrowHookUpRight from "../../Icons/ArrowHookUpRight.tsx";
import Save from "../../Icons/Save.tsx";

export interface SettingsWrapperProps {
  settings: string[];
  children: React.ReactNode;
}

export interface SettingContextProps {
  values: {
    [key: string]: string;
  };
  setSettings: (settings: { [key: string]: string }) => void;
  formRef?: React.RefObject<HTMLFormElement>;
}

type SettingsLoadState = { status: "loading" | "ready" } | { status: "error"; error: unknown };

const SavingFloatContainer = styled(Box)(({ theme }) => ({
  padding: theme.spacing(2),
  border: `1px solid ${theme.palette.divider}`,
  borderRadius: theme.shape.borderRadius,
  marginTop: theme.spacing(2),
  position: "fixed",
  backgroundColor: theme.palette.background.paper,
  bottom: 23,
  zIndex: theme.zIndex.modal,
}));

export interface SavingFloatProps {
  disabled?: boolean;
  in: boolean;
  submitting: boolean;
  revert: () => void;
  submit: () => void;
}

export const SavingFloat = ({ in: inProp, submitting, revert, submit, disabled }: SavingFloatProps) => {
  const { t } = useTranslation("dashboard");
  return (
    <>
      <Box sx={{ height: 70 }} />
      <Grow in={inProp}>
        <SavingFloatContainer>
          <LoadingButton
            loading={submitting}
            onClick={submit}
            variant={"contained"}
            startIcon={<Save />}
            disabled={disabled}
          >
            <span>{t("settings.save")}</span>
          </LoadingButton>
          <SecondaryButton
            disabled={submitting}
            onClick={revert}
            sx={{ ml: 1 }}
            variant={"contained"}
            startIcon={<ArrowHookUpRight />}
          >
            {t("settings.revert")}
          </SecondaryButton>
        </SavingFloatContainer>
      </Grow>
    </>
  );
};

export const SettingContext = createContext<SettingContextProps>({
  values: {},
  setSettings: () => {},
});

const SettingsWrapper = ({ settings, children }: SettingsWrapperProps) => {
  const dispatch = useAppDispatch();
  const { t } = useTranslation("dashboard");
  const [values, setValues] = useState<{ [key: string]: string }>({});
  const [modifiedValues, setModifiedValues] = useState<{
    [key: string]: string;
  }>({});
  const [loadState, setLoadState] = useState<SettingsLoadState>({ status: "loading" });
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [submitting, setSubmitting] = useState(false);
  const setSettings = (settings: { [key: string]: string }) => {
    setModifiedValues((prev) => ({ ...prev, ...settings }));
  };
  const formRef = useRef<HTMLFormElement>(null);

  const showSaveButton = useMemo(() => {
    return JSON.stringify(modifiedValues) !== JSON.stringify(values);
  }, [modifiedValues, values]);

  useEffect(() => {
    let active = true;
    setLoadState({ status: "loading" });
    dispatch(
      getSettings({
        keys: settings,
      }),
    )
      .then((res) => {
        if (!active) {
          return;
        }
        setValues(res);
        setModifiedValues(res);
        setLoadState({ status: "ready" });
      })
      .catch((error: unknown) => {
        if (active) {
          setLoadState({ status: "error", error });
        }
      });

    return () => {
      active = false;
    };
  }, [dispatch, settings, loadAttempt]);

  const revert = () => {
    setModifiedValues(values);
  };

  const submit = () => {
    if (loadState.status !== "ready" || submitting) {
      return;
    }

    if (formRef.current) {
      if (!formRef.current.checkValidity()) {
        formRef.current.reportValidity();
        return;
      }
    }

    const modified: { [key: string]: string } = {};
    Object.keys(modifiedValues).forEach((key) => {
      if (modifiedValues[key] !== values[key]) {
        modified[key] = modifiedValues[key];
      }
    });

    setSubmitting(true);
    dispatch(
      sendSetSetting({
        settings: modified,
      }),
    )
      .then((res) => {
        setValues((s) => ({ ...s, ...res }));
        setModifiedValues((s) => ({ ...s, ...res }));
      })
      .finally(() => {
        setSubmitting(false);
      });
  };

  return (
    <SettingContext.Provider
      value={{
        values: modifiedValues,
        setSettings,
        formRef,
      }}
    >
      <SwitchTransition>
        <CSSTransition
          addEndListener={(node, done) => node.addEventListener("transitionend", done, false)}
          classNames="fade"
          key={loadState.status}
        >
          <Box sx={{ mt: 3 }}>
            {loadState.status === "loading" && (
              <Box
                sx={{
                  pt: 20,
                  height: "100%",
                  display: "flex",
                  justifyContent: "center",
                  alignItems: "center",
                }}
              >
                <FacebookCircularProgress />
              </Box>
            )}
            {loadState.status === "error" && (
              <Alert
                severity="error"
                action={
                  <SecondaryButton
                    color="inherit"
                    size="small"
                    onClick={() => setLoadAttempt((attempt) => attempt + 1)}
                  >
                    {t("application:uploader.retry")}
                  </SecondaryButton>
                }
              >
                {loadState.error instanceof Error ? loadState.error.message : t("common:unknownError")}
              </Alert>
            )}
            {loadState.status === "ready" && (
              <Box>
                {children}
                <SavingFloat in={showSaveButton} submitting={submitting} revert={revert} submit={submit} />
              </Box>
            )}
          </Box>
        </CSSTransition>
      </SwitchTransition>
    </SettingContext.Provider>
  );
};

export default SettingsWrapper;
