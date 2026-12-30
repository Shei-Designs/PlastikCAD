// What a response hands over to the main thread rather than copying: the
// buffers behind its meshes.
import type { MeshData } from '../geometry/mesh';
import type { WorkerResponse } from './protocol';

type View = { buffer: ArrayBufferLike } | undefined;

const meshViews = (mesh: MeshData | null): View[] => (mesh ? [mesh.positions, mesh.triangles] : []);

function viewsOf(msg: WorkerResponse): View[] {
  switch (msg.type) {
    case 'built':
      return [
        msg.result.render.positions,
        msg.result.render.normals,
        msg.result.render.uv,
        msg.result.faces?.source,
        msg.result.bvh.boxes,
        msg.result.bvh.nodes,
        msg.result.bvh.order,
        msg.result.edges,
      ];
    case 'trackLooks': {
      const r = msg.result;
      if (!r) return [];
      const piece = (p: { render: { positions: Float32Array; normals: Float32Array }; edges?: Float32Array } | null): View[] => (p ? [p.render.positions, p.render.normals, p.edges] : []);
      return [...piece(r.still), r.still.bvh.boxes, r.still.bvh.nodes, r.still.bvh.order, ...piece(r.sprocket), ...piece(r.road), ...piece(r.idler)];
    }
    case 'exportedStep':
      return [msg.result.bytes];
    case 'imported':
      // The meshes travel as text; only the pictures that came with a model are arrays.
      return msg.result.kind === 'model' ? msg.result.parts.map((p) => p.image?.bytes) : [];
    case 'unzipped':
      return msg.result.map((f) => f.bytes);
    case 'features':
      return [msg.result.regionOf, msg.result.normals, msg.result.surface.corners, msg.result.surface.triangles, msg.result.surface.across];
    case 'exported':
      return [...meshViews(msg.result.mesh), msg.result.faces?.source, msg.result.uv];
    case 'exportedColored':
      return msg.result.objects.flatMap((o) => o.parts.flatMap((p) => meshViews(p.mesh)));
    case 'collisionMeshes':
      return msg.result.flatMap(meshViews);
    case 'robotGeometry':
      return msg.result.flatMap((l) => [...l.visual.flatMap((p) => meshViews(p.mesh)), ...meshViews(l.collision), ...(l.hulls ?? []).flatMap(meshViews)]);
    default:
      return [];
  }
}

/**
 * The buffers of a response's arrays, each named once: a list that names a
 * buffer twice is refused, and two parts of a result may be one mesh (an open
 * mesh that is its own collision shape).
 */
export function transferOf(msg: WorkerResponse): Transferable[] {
  const buffers = new Set<ArrayBufferLike>();
  for (const view of viewsOf(msg)) if (view) buffers.add(view.buffer);
  return [...buffers] as Transferable[];
}
