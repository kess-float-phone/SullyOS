import React from 'react';
import { resolveSARSimulationModules, resolveSARUserMaskProfile, resolveSARWorldlineProfile, type SARIdentityCard } from '../../utils/vrWorld/sarSimulation';

/** The archive and reader expose the same opening dossier; live director facts stay private. */
export const SARIdentityDetails: React.FC<{ card: SARIdentityCard }> = ({ card }) => {
    const world = resolveSARWorldlineProfile(card);
    const mask = resolveSARUserMaskProfile(card);
    const { variant, story } = resolveSARSimulationModules(card);
    return <>
        <details className="sarc-card-fold"><summary>你們在這裡的身份</summary>
            <h3>{card.charName}</h3><p>{card.profile.identity}</p>
            <h3>另一段人生</h3><p>{card.profile.lifePatch}</p>
            <h3>與你的關係</h3><p>{card.profile.relationship}</p>
            <h3>角色堅持的事</h3><p>{card.profile.steelSeal}</p>
            <h3>隨之而來的代價</h3><p>{card.profile.patchCost}</p>
            <h3>表達與行為</h3><p>{card.profile.behaviorShift}</p>
            <h3>{mask.title}</h3><p>{mask.identity}</p><p>{mask.lifePatch}</p>
        </details>
        <details className="sarc-card-fold"><summary>世界與開場</summary>
            <h3>來自兩枚模組</h3><p>{variant?.title || card.variantId} · {story?.title || card.storyId}</p>
            <h3>{world.worldName}</h3><p>{world.worldPremise}</p>
            <h3>已發生的前情</h3><p>{world.arrivalPoint}</p>
            <h3>開場時的狀況</h3><p>{world.activeCrisis}</p>
            <h3>角色起初關心的事</h3><p>{world.sharedObjective}</p>
            <h3>故事裡的時間</h3><p>{world.countdown}</p>
            <h3>故事的開頭</h3><p>{card.profile.openingScene}</p><p>{card.profile.openingLine}</p>
            <h3>你可以從這裡開始</h3><p>{card.profile.playerPrompt}</p>
            <small>這裡是身份卡中的開場資料，後續變化以正文為準。</small>
        </details>
    </>;
};
