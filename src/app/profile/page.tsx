import { requireUser } from "@/server/current-user";
import { getTrend14, getTodayEvidence, getTodayFunnel } from "@/server/services/progress";
import { computeFullProfile } from "@/server/services/learning-profile";
import { getTrajectory } from "@/server/services/trajectory";
import { buildReadiness } from "@/server/services/readiness";
import { buildLearningMemory } from "@/server/services/learning-memory";
import { learner } from "@/server/services/learner";
import { ProfileView } from "./view";

export default async function ProfilePage() {
  const cu = await requireUser();
  const userId = cu.user.id;
  const L = learner(userId, cu.profile);
  const now = new Date().getTime();
  const since = new Date(now).setHours(0, 0, 0, 0);

  const [fullProfile, trend, vocab, chunks, items, misses, errors, trajectory, funnel, evidence, readiness, memory] =
    await Promise.all([
      computeFullProfile(L),
      getTrend14(userId),
      L.vocab(),
      L.chunks(),
      L.items(),
      L.listeningMisses(),
      L.errors(),
      getTrajectory(userId, 30),
      getTodayFunnel(userId),
      getTodayEvidence(userId, since),
      buildReadiness(L, cu.user.examProfile),
      buildLearningMemory(L),
    ]);

  const listeningMisses: Record<string, number> = {};
  for (const miss of misses) listeningMisses[miss.category] = (listeningMisses[miss.category] ?? 0) + 1;

  return (
    <ProfileView
      profile={{
        ieltsOverall: cu.profile.ieltsOverall,
        ieltsListening: cu.profile.ieltsListening,
        ieltsReading: cu.profile.ieltsReading,
        ieltsWriting: cu.profile.ieltsWriting,
        ieltsSpeaking: cu.profile.ieltsSpeaking,
        cefr: cu.profile.cefr,
        immersionLevel: cu.profile.immersionLevel,
        dailyMinutes: cu.profile.dailyMinutes,
        grammarWeaknesses: cu.profile.grammarWeaknesses,
        speakingWeaknesses: cu.profile.speakingWeaknesses,
        listeningWeaknesses: cu.profile.listeningWeaknesses,
      }}
      fullProfile={fullProfile}
      trajectory={{
        trends: trajectory.trends,
        plateau: trajectory.plateau,
        acceleration: trajectory.acceleration,
        snapshotCount: trajectory.snapshots.length,
      }}
      memory={memory}
      stats={{
        activeVocabulary: vocab.filter((v) => v.status === "active").length,
        passiveVocabulary: vocab.filter((v) => v.status === "passive").length,
        activeChunks: chunks.filter((c) => c.activatedAt !== null).length,
        retrievalAccuracy: fullProfile.overall.find((d) => d.key === "retrieval_accuracy")?.score ?? null,
        averageStrength: chunks.length ? Math.round(chunks.reduce((a, c) => a + c.retrievalStrength, 0) / chunks.length) : null,
        dueNow: items.filter((i) => i.dueAt <= now).length,
        totalItems: items.length,
        trend,
        listeningMisses,
      }}
      funnel={funnel}
      readiness={readiness}
      evidence={{
        ...evidence,
        savedExpressions: chunks.filter((c) => c.createdAt >= since).length,
        wordsAdded: vocab.filter((v) => v.createdAt >= since).length,
        errorsCaptured: errors.filter((e) => e.createdAt >= since).length,
      }}
    />
  );
}
