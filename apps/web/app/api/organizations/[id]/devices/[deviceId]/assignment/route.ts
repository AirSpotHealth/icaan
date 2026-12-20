import { sensorRequest, validID } from "@/lib/services/sensor-api";
import { reply } from "@/lib/services/request";

async function assignment(
  request: Request,
  context: { params: Promise<{ id: string; deviceId: string }> },
) {
  const { id, deviceId } = await context.params;
  if (!validID(id) || !validID(deviceId))
    return reply({ error: "Invalid device." }, 400);
  return sensorRequest(
    request,
    `/api/v1/organizations/${id}/devices/${deviceId}/assignment`,
  );
}
export { assignment as GET, assignment as POST };
