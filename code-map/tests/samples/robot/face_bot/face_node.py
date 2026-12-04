"""Face detection on camera frames."""
import mediapipe as mp
from rclpy.node import Node


class FaceNode(Node):
    def __init__(self):
        super().__init__('face_node')
        self.detector = mp.solutions.face_detection.FaceDetection()
        self.create_subscription(Image, '/image', self.on_image, 10)
        self.pub = self.create_publisher(Point, '/face_pos', 10)

    def on_image(self, frame):
        faces = self.detect_face(frame)
        if faces:
            self.pub.publish(faces[0])

    def detect_face(self, frame):
        return self.detector.process(frame)
