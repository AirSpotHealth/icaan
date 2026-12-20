import { sensorRequest, validID } from "@/lib/services/sensor-api";
import { reply } from "@/lib/services/request";

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const { id } = await context.params;
  if (!validID(id)) return reply({ error: "Invalid event." }, 400);
  return sensorRequest(request, `/api/v1/measurements/${id}/approval`);
}
