import { requireUser } from "@/server/current-user";
import { getTrend14, getTodayEvidence, getTodayFunnel } from "@/server/services/progress";
import { computeFullProfile } from "@/server/services/learning-profile";
import { getUserVocabulary, getUserChunks } from "@/server/services/bank";
import { retrievalStats } from "@/server/services/retrieval";
import { getListeningProfile, missStats } from "@/server/services/listening";
import { getTrajectory } from "@/server/services/trajectory";
import { buildReadiness } from "@/server/services/readiness";
import { buildLearningMemory } from "@/server/services/learning-memory";
import { learner } from "@/server/services/learner";
import { ProfileView } from "./view";

export default async function ProfilePage() {
  const cu = await requireUser();
  const userId = cu.user.id;
  const L = learner(userId);

  const [fullProfile, trend, vocab, chunks, retrieval, lProfile, lMisses, trajectory, funnel, evidence, readiness, memory] =
    await Promise.all([
      computeFullProfile(L),
      getTrend14(userId),
      getUserVocabulary(userId),
      getUserChunks(userId),
      retrievalStats(userId),
      getListeningProfile(userId),
      missStats(userId),
      getTrajectory(userId, 30),
      getTodayFunnel(userId),
      getTodayEvidence(userId),
      buildReadiness(L, cu.user.examProfile),
      buildLearningMemory(userId),
    ]);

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
        retrievalAccuracy: retrieval.accuracy30d,
        averageStrength: chunks.length ? Math.round(chunks.reduce((a, c) => a + c.retrievalStrength, 0) / chunks.length) : null,
        daysStudied: 0,
        dueNow: retrieval.dueNow,
        totalItems: retrieval.totalItems,
        todayFunnel: funnel,
        vocabStatusCounts: {
          passive: vocab.filter((v) => v.status === "passive").length,
          active: vocab.filter((v) => v.status === "active").length,
        },
        chunkCount: chunks.length,
        trend,
        listening: { profile: lProfile, misses: lMisses },
      }}
      funnel={funnel}
      readiness={readiness}
      evidence={evidence}
    />
  );
}
