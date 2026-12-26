import type { FastifyInstance } from "fastify";
import { API_PATHS, CreateMeetingRequestSchema, MeetingAudioRequestSchema, MeetingChatRequestSchema, MeetingNotesRequestSchema, TranscribeRequestSchema, UpdateMeetingRequestSchema } from "@pexveth/api-contracts";
import type { AuthService } from "../../auth/service";
import type { MeetingService } from "../../services/voice/meetings";
import type { Transcriber } from "../../services/voice/transcriber";
import { authContext, parseBody, requireAuth } from "./auth";

/** Speech to text for voice chat, and meetings (D-052). Audio is passed on and never stored. */
export function registerVoiceRoutes(app: FastifyInstance, deps: { auth: AuthService; transcriber: Transcriber; meetings: MeetingService }): void {
  const { transcriber, meetings } = deps;
  const guard = { preHandler: requireAuth(deps.auth) };
  type One = { Params: { meetingId: string } };

  app.get(API_PATHS.voice, guard, () => transcriber.state());

  app.post(API_PATHS.voiceTranscribe, { ...guard, bodyLimit: 12 * 1024 * 1024 }, async (request) => ({ text: await transcriber.transcribe(parseBody(TranscribeRequestSchema, request.body).audio) }));

  app.get(API_PATHS.meetings, guard, async (request) => ({ meetings: await meetings.list(authContext(request).userId) }));

  app.post(API_PATHS.meetings, guard, async (request, reply) => {
    const { title } = parseBody(CreateMeetingRequestSchema, request.body);
    return reply.status(201).send({ meeting: await meetings.create(authContext(request).userId, title) });
  });

  app.get<One>(API_PATHS.meeting, guard, async (request) => ({ meeting: await meetings.get(authContext(request).userId, request.params.meetingId) }));

  app.patch<One>(API_PATHS.meeting, guard, async (request) => ({ meeting: await meetings.update(authContext(request).userId, request.params.meetingId, parseBody(UpdateMeetingRequestSchema, request.body)) }));

  app.delete<One>(API_PATHS.meeting, guard, async (request, reply) => {
    await meetings.remove(authContext(request).userId, request.params.meetingId);
    return reply.status(204).send();
  });

  app.post<One>(API_PATHS.meetingAudio, { ...guard, bodyLimit: 9 * 1024 * 1024 }, async (request) => ({
    text: await meetings.hear(authContext(request).userId, request.params.meetingId, parseBody(MeetingAudioRequestSchema, request.body)),
  }));

  app.post<One>(API_PATHS.meetingNotes, guard, async (request) => ({ meeting: await meetings.writeNotes(authContext(request).userId, request.params.meetingId, parseBody(MeetingNotesRequestSchema, request.body)) }));

  app.post<One>(API_PATHS.meetingChat, guard, async (request) => ({ meeting: await meetings.discuss(authContext(request).userId, request.params.meetingId, parseBody(MeetingChatRequestSchema, request.body).model) }));
}
