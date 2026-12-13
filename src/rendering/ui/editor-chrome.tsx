import { AnimatePresence, LayoutGroup, MotionConfig } from "motion/react";
import { editorLocalizationContext, useEditorLocalization } from "./localization";
import { toolbarMotionContext, useToolbarMotion } from "./toolbar-motion";
import { useId, useMemo, useRef } from "react";

import type { InkbookEditorChromeProps } from "./editor-chrome-types";
import { InkbookToolbar } from "./toolbar";
import { OnboardingInvitation } from "./onboarding-invitation";
import type { ToolbarActionConfirmation } from "./toolbar-types";
import { createPortal } from "react-dom";

export type { InkbookEditorChromeProps } from "./editor-chrome-types";

const confirmationLabels = {
  copy: "editor.ui.copied",
  cut: "editor.ui.cut",
  paste: "editor.ui.pasted",
} as const satisfies Record<ToolbarActionConfirmation["action"], string>;

export function InkbookEditorChrome(props: InkbookEditorChromeProps) {
  const localization = useEditorLocalization(props.localization);
  const composition = useRef<HTMLDivElement>(null);
  const motionState = useToolbarMotion(composition);
  const foreignWindow = props.ownerDocument.defaultView !== window;
  const presentationMotion = useMemo(
    () => ({ ...motionState, foreignWindow }),
    [motionState, foreignWindow],
  );
  const motionGroupId = useId();
  const confirmation = props.toolbarState.actionConfirmation;

  return (
    <editorLocalizationContext.Provider value={localization}>
      <toolbarMotionContext.Provider value={presentationMotion}>
        <MotionConfig reducedMotion={motionState.reduced ? "always" : "never"}>
          <LayoutGroup id={motionGroupId}>
            <div className="inkbook-toolbar-shell">
              <InkbookToolbar
                compositionRef={composition}
                layout={props.layout}
                leftHanded={props.leftHanded}
                onAction={props.onToolbarAction}
                renderIcon={props.renderIcon}
                selectionArea={props.selectionArea}
                selectedShape={props.selectedShape}
                shapeIcon={props.shapeIcon}
                state={props.toolbarState}
                styleIcon={props.styleIcon}
              />
            </div>
            <output className="inkbook-menu-visually-hidden" aria-atomic="true">
              {confirmation == null ? null : (
                <span key={confirmation.sequence}>
                  {localization.t(confirmationLabels[confirmation.action])}
                </span>
              )}
            </output>
            <AnimatePresence>
              {props.onboarding === undefined ? null : (
                <PortalInvitation
                  key="onboarding"
                  invitation={props.onboarding}
                  renderIcon={props.renderIcon}
                />
              )}
            </AnimatePresence>
          </LayoutGroup>
        </MotionConfig>
      </toolbarMotionContext.Provider>
    </editorLocalizationContext.Provider>
  );
}

function PortalInvitation({
  invitation,
  renderIcon,
}: {
  readonly invitation: NonNullable<InkbookEditorChromeProps["onboarding"]>;
  readonly renderIcon: InkbookEditorChromeProps["renderIcon"];
}) {
  return createPortal(
    <OnboardingInvitation {...invitation} renderIcon={renderIcon} />,
    invitation.container,
  );
}
